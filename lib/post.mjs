import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./exec.mjs";
import { FOOTER_START, MARKER, parseMarker, renderManifest } from "./render.mjs";

const START = "<!-- evidence-kit:start -->";
const END = "<!-- evidence-kit:end -->";
const ATTACH_MIN = [2, 99, 0];

function gh(args, opts = {}) {
  const res = run("gh", args, opts);
  if (res.missing) throw new Error("The GitHub CLI (gh) is not installed.");
  return res;
}

function ghOk(args, opts) {
  const res = gh(args, opts);
  if (res.code !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(res.stderr || res.stdout).trim()}`);
  return res.stdout.trim();
}

export function ghVersion() {
  const res = gh(["--version"]);
  const m = res.stdout.match(/gh version (\d+)\.(\d+)\.(\d+)/);
  return m ? m.slice(1).map(Number) : null;
}

function versionAtLeast(v, min) {
  for (let i = 0; i < 3; i++) {
    if (v[i] > min[i]) return true;
    if (v[i] < min[i]) return false;
  }
  return true;
}

/**
 * Can this environment upload attachments? `gh --attach` accepts OAuth logins
 * and personal access tokens only; GitHub App installation tokens (ghs_, which
 * includes the Actions GITHUB_TOKEN) and user-to-server tokens (ghu_) are
 * refused.
 */
export function attachSupport(env = process.env) {
  const v = ghVersion();
  if (!v) return { ok: false, reason: "could not read the gh version" };
  if (!versionAtLeast(v, ATTACH_MIN)) return { ok: false, reason: `gh ${v.join(".")} has no --attach; update to 2.99.0 or later` };
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  if (token.startsWith("ghs_"))
    return { ok: false, reason: "the token is a GitHub App installation token (such as the Actions GITHUB_TOKEN), which GitHub's attachment upload rejects; use a personal access token" };
  if (token.startsWith("ghu_")) return { ok: false, reason: "gh --attach refuses GitHub App user-to-server tokens (ghu_); use a personal access token" };
  return { ok: true, reason: null, version: v.join(".") };
}

export function currentPr(cwd) {
  const res = gh(["pr", "view", "--json", "number,headRefOid,url,headRepositoryOwner,headRepository"], { cwd });
  if (res.code !== 0) return null;
  return JSON.parse(res.stdout);
}

function repoSlug(cwd) {
  return ghOk(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd });
}

/** Replace ./N-name media references with a note when attaching is impossible. */
export function stripMedia(markdown, attachments, reason) {
  let out = markdown;
  for (const a of attachments) {
    const ref = `./${a.name}`;
    out = out.replace(new RegExp(`!\\[([^\\]]*)\\]\\(${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`, "g"), `\`${a.name}\` _(not attached)_`);
  }
  if (attachments.length) out += `\n> [!NOTE]\n> ${attachments.length} media file(s) were not attached: ${reason}.\n`;
  return out;
}

/**
 * After gh uploads, every ./N-name reference should be an uploaded URL. If gh
 * appended URLs instead of rewriting a reference, move them into place.
 */
export function healBody(body, attachments) {
  const leftover = attachments.filter((a) => body.includes(`./${a.name}`));
  if (!leftover.length) return { body, healed: false, leftover: [] };
  const urlRe = /https:\/\/github\.com\/user-attachments\/(?:assets|files)\/[A-Za-z0-9-]+(?:\/[^\s)]*)?/g;
  // The footer of the current format, or of the format before it.
  const markerAt = [FOOTER_START, "<sub>evidence-kit"].map((f) => body.lastIndexOf(f)).find((i) => i !== -1) ?? -1;
  const tailStart = markerAt === -1 ? 0 : markerAt;
  const tail = body.slice(tailStart);
  const appended = [...tail.matchAll(urlRe)].map((m) => m[0]);
  if (appended.length < leftover.length) return { body, healed: false, leftover };
  let head = body.slice(0, tailStart);
  let rest = tail;
  leftover.forEach((a, i) => {
    head = head.split(`./${a.name}`).join(appended[i]);
  });
  for (const url of appended.slice(0, leftover.length)) {
    rest = rest.replace(new RegExp(`^.*${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*\\n?`, "m"), "");
  }
  return { body: head + rest, healed: true, leftover: [] };
}

function listMarkerComments(slug, pr, cwd) {
  const res = gh(
    ["api", `repos/${slug}/issues/${pr}/comments`, "--paginate", "--jq", ".[] | {id: .id, login: .user.login, body: .body}"],
    { cwd },
  );
  if (res.code !== 0) throw new Error(`Could not list PR comments: ${res.stderr.trim()}`);
  return res.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.body?.includes(MARKER));
}

function whoAmI(cwd) {
  const res = gh(["api", "user", "--jq", ".login"], { cwd });
  return res.code === 0 ? res.stdout.trim() : null;
}

/**
 * Post (or refresh) the evidence. Returns a report object.
 */
export function postEvidence({ root, manifest, pr, target = "comment", dryRun = false, maxTranscriptLines, env = process.env, log = () => {} }) {
  const info = pr ? null : currentPr(root);
  const number = pr ?? info?.number;
  if (!number) throw new Error("No pull request found for this branch. Open one first or pass --pr <number>.");
  const localHead = manifest.head;
  const prHead = info?.headRefOid ?? null;
  const rendered = renderManifest(manifest, { root, currentHead: localHead, maxTranscriptLines });
  const support = rendered.attachments.length ? attachSupport(env) : { ok: true };
  let markdown = support.ok ? rendered.markdown : stripMedia(rendered.markdown, rendered.attachments, support.reason);
  const attachments = support.ok ? rendered.attachments : [];

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-kit-"));
  try {
    for (const a of attachments) {
      if (!fs.existsSync(a.src)) throw new Error(`Media file is missing: ${a.src}`);
      fs.copyFileSync(a.src, path.join(dir, a.name));
    }
    const report = {
      pr: number,
      target,
      attached: attachments.map((a) => a.name),
      attach_skipped: support.ok ? null : support.reason,
      head: localHead,
      pr_head: prHead,
      warnings: [],
    };
    if (prHead && prHead !== localHead)
      report.warnings.push(`The PR head (${prHead.slice(0, 7)}) differs from local HEAD (${localHead.slice(0, 7)}). Push first, or the gate will call this evidence stale.`);
    const attachFlags = attachments.flatMap((a) => ["--attach", path.join(dir, a.name)]);

    if (target === "body") {
      const current = ghOk(["pr", "view", String(number), "--json", "body", "--jq", ".body"], { cwd: root });
      const section = `${START}\n${markdown}\n${END}`;
      const re = new RegExp(`${START}[\\s\\S]*?${END}`);
      const next = re.test(current) ? current.replace(re, section) : `${current.trimEnd()}\n\n${section}\n`;
      fs.writeFileSync(path.join(dir, "body.md"), next);
      if (dryRun) return { ...report, dry_run: true, markdown: next };
      ghOk(["pr", "edit", String(number), "--body-file", path.join(dir, "body.md"), ...attachFlags], { cwd: root });
      let posted = ghOk(["pr", "view", String(number), "--json", "body", "--jq", ".body"], { cwd: root });
      const healed = healBody(posted, attachments);
      if (healed.healed) {
        fs.writeFileSync(path.join(dir, "healed.md"), healed.body);
        ghOk(["pr", "edit", String(number), "--body-file", path.join(dir, "healed.md")], { cwd: root });
        posted = healed.body;
      }
      report.unresolved = attachments.filter((a) => posted.includes(`./${a.name}`)).map((a) => a.name);
      return report;
    }

    fs.writeFileSync(path.join(dir, "body.md"), markdown);
    if (dryRun) return { ...report, dry_run: true, markdown };
    const slug = repoSlug(root);
    const me = whoAmI(root);
    const old = listMarkerComments(slug, number, root).filter((c) => !me || c.login === me);
    const url = ghOk(["pr", "comment", String(number), "--body-file", path.join(dir, "body.md"), ...attachFlags], { cwd: root });
    const id = url.match(/issuecomment-(\d+)/)?.[1];
    report.url = url.split("\n").pop();
    if (id) {
      const body = ghOk(["api", `repos/${slug}/issues/comments/${id}`, "--jq", ".body"], { cwd: root });
      const healed = healBody(body, attachments);
      if (healed.healed) {
        fs.writeFileSync(path.join(dir, "healed.md"), healed.body);
        ghOk(["api", "-X", "PATCH", `repos/${slug}/issues/comments/${id}`, "-F", `body=@${path.join(dir, "healed.md")}`], { cwd: root });
      }
      const final = healed.healed ? healed.body : body;
      report.unresolved = attachments.filter((a) => final.includes(`./${a.name}`)).map((a) => a.name);
    }
    for (const c of old) {
      if (String(c.id) === id) continue;
      const del = gh(["api", "-X", "DELETE", `repos/${slug}/issues/comments/${c.id}`], { cwd: root });
      if (del.code !== 0) report.warnings.push(`Could not delete old evidence comment ${c.id}: ${del.stderr.trim()}`);
    }
    report.replaced = old.length;
    log(`posted ${report.url}`);
    return report;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export { parseMarker };
