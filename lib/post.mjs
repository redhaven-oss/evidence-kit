import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./exec.mjs";
import { checkPr } from "./gate.mjs";
import { originSlug } from "./git.mjs";
import { FOOTER_START, MARKER, parseMarker, renderManifest } from "./render.mjs";

/** @import { Gate, Log } from "./types.d.ts" */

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
  const token = tokenSupport(env);
  return token.ok ? { ok: true, reason: null, version: v.join(".") } : token;
}

/** Can this token upload user attachments? Shared by `--attach` and the artifact path. */
export function tokenSupport(env = process.env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  if (token.startsWith("ghs_"))
    return { ok: false, reason: "the token is a GitHub App installation token (such as the Actions GITHUB_TOKEN), which GitHub's attachment upload rejects; use a personal access token" };
  if (token.startsWith("ghu_")) return { ok: false, reason: "GitHub's attachment upload refuses GitHub App user-to-server tokens (ghu_); use a personal access token" };
  return { ok: true, reason: null };
}

// The content types GitHub's attachment upload accepts, as gh sends them.
export const CONTENT_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};
const VIDEO = new Set([".mp4", ".mov", ".webm"]);

/**
 * Upload one file to GitHub's attachment storage, the same request `gh --attach`
 * makes, and return its URL. gh adds its own login to the request.
 */
function uploadAsset(file, name, repoId, cwd) {
  const ext = path.extname(name).toLowerCase();
  const type = CONTENT_TYPES[ext];
  if (!type) throw new Error(`${name} is not a file type GitHub's attachment upload accepts`);
  const host = process.env.GH_HOST && process.env.GH_HOST !== "github.com" ? process.env.GH_HOST : "github.com";
  const q = new URLSearchParams({ name, content_type: type, repository_id: String(repoId) });
  const res = gh(
    ["api", "-X", "POST", `https://uploads.${host}/user-attachments/assets?${q}`, "--input", file, "-H", "Content-Type: application/octet-stream", "--jq", ".url"],
    { cwd },
  );
  const url = res.stdout.trim();
  if (res.code !== 0 || !/^https:\/\//.test(url)) throw new Error(`could not upload ${name}: ${(res.stderr || res.stdout).trim() || "no URL returned"}`);
  return url;
}

/** Point each ./N-name reference at its uploaded URL. A video becomes a bare URL, which GitHub shows as a player. */
export function linkUploads(markdown, uploaded) {
  let out = markdown;
  for (const { name, url } of uploaded) {
    const ref = `./${name}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (VIDEO.has(path.extname(name).toLowerCase())) out = out.replace(new RegExp(`!\\[[^\\]]*\\]\\(${ref}\\)`, "g"), url);
    out = out.split(`./${name}`).join(url);
  }
  return out;
}

export function currentPr(cwd) {
  const res = gh(["pr", "view", "--json", "number,headRefOid,url,headRepositoryOwner,headRepository"], { cwd });
  if (res.code !== 0) return null;
  return JSON.parse(res.stdout);
}

function repoSlug(cwd) {
  // GITHUB_REPOSITORY or the origin remote first: `gh repo view` needs GraphQL.
  return process.env.GITHUB_REPOSITORY || originSlug(cwd) || ghOk(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd });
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

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Write the evidence as a pull request artifact (GitHub public preview). The
 * artifact is created or replaced by name for the caller, so there is always
 * one. Media are uploaded first and linked by URL, because an artifact is
 * Markdown only. Throws with the HTTP error when GitHub refuses, so the caller
 * can fall back to a comment.
 */
function postArtifact({ root, slug, number, name, markdown, attachments, dir, commitOid }) {
  const uploaded = [];
  const failed = [];
  if (attachments.length) {
    const repoId = ghOk(["api", `repos/${slug}`, "--jq", ".id"], { cwd: root });
    for (const a of attachments) {
      try {
        uploaded.push({ name: a.name, url: uploadAsset(path.join(dir, a.name), a.name, repoId, root) });
      } catch (e) {
        failed.push({ name: a.name, error: e.message.match(/HTTP \d{3}/)?.[0] ?? e.message.slice(0, 120) });
      }
    }
  }
  // A comment would upload through the same endpoint, so a failed upload is no reason
  // to leave the artifact: write it with a note where the media would be.
  let body = linkUploads(markdown, uploaded);
  if (failed.length) body = stripMedia(body, failed, `the upload failed (${[...new Set(failed.map((f) => f.error))].join(", ")})`);
  const input = path.join(dir, "artifact.json");
  const endpoint = `repos/${slug}/pulls/${number}/artifacts/${encodeURIComponent(name)}`;
  const put = (withCommit) => {
    fs.writeFileSync(input, JSON.stringify(withCommit && commitOid ? { body, commit_oid: commitOid } : { body }));
    return gh(["api", "-X", "PUT", endpoint, "--input", input, "--jq", ".number"], { cwd: root });
  };
  let res = put(true);
  // Writes can be throttled for a short time; try once more.
  if (res.code !== 0 && /HTTP 429/.test(res.stderr)) {
    sleepMs(10_000);
    res = put(true);
  }
  // A commit GitHub does not know yet (not pushed) is not a reason to give up.
  if (res.code !== 0 && commitOid && /HTTP 422/.test(res.stderr)) res = put(false);
  if (res.code !== 0) {
    const message = (res.stderr || res.stdout).trim().replace(/^gh: /, "") || "the artifact was not written";
    throw Object.assign(new Error(message), { uploaded: uploaded.length || failed.length ? body : null });
  }
  return { body, number: res.stdout.trim(), uploaded: uploaded.length, failed };
}

/**
 * Post (or refresh) the evidence. Returns a report object.
 */
export function postEvidence({ root, manifest, pr, target = "artifact", artifactName = "Evidence", gate = /** @type {Gate | null} */ (null), dryRun = false, maxTranscriptLines, env = process.env, log = /** @type {Log} */ (() => {}) }) {
  const info = pr ? null : currentPr(root);
  const number = pr ?? info?.number;
  if (!number) throw new Error("No pull request found for this branch. Open one first or pass --pr <number>.");
  const localHead = manifest.head;
  let prHead = info?.headRefOid ?? null;
  const rendered = renderManifest(manifest, { root, currentHead: localHead, maxTranscriptLines });
  const support = !rendered.attachments.length ? { ok: true } : target === "artifact" ? tokenSupport(env) : attachSupport(env);
  const markdown = support.ok ? rendered.markdown : stripMedia(rendered.markdown, rendered.attachments, support.reason);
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
      warnings: /** @type {string[]} */ ([]),
    };
    if (prHead && prHead !== localHead)
      report.warnings.push(`The PR head (${prHead.slice(0, 7)}) differs from local HEAD (${localHead.slice(0, 7)}). Push first, or the PR will show this evidence as stale.`);

    if (target === "body") return postBody({ root, number, markdown, attachments, dir, dryRun, report });
    if (dryRun) return { ...report, dry_run: true, markdown };

    const slug = repoSlug(root);
    const me = whoAmI(root);
    let uploadedBody = null;
    if (target === "artifact") {
      if (!prHead) prHead = gh(["api", `repos/${slug}/pulls/${number}`, "--jq", ".head.sha"], { cwd: root }).stdout.trim() || null;
      try {
        const art = postArtifact({ root, slug, number, name: artifactName, markdown, attachments, dir, commitOid: prHead === localHead ? localHead : null });
        report.where = "artifact";
        report.artifact = { name: artifactName, number: art.number };
        report.url = `https://github.com/${slug}/pull/${number}`;
        report.unresolved = attachments.filter((a) => art.body.includes(`./${a.name}`)).map((a) => a.name);
        if (art.failed.length)
          report.warnings.push(`${art.failed.length} media file(s) could not be uploaded (${art.failed.map((f) => `${f.name}: ${f.error}`).join("; ")}). The artifact says so in their place.`);
        // One place for the evidence: remove this poster's older evidence comments.
        const old = listMarkerComments(slug, number, root).filter((c) => !me || c.login === me);
        for (const c of old) {
          const del = gh(["api", "-X", "DELETE", `repos/${slug}/issues/comments/${c.id}`], { cwd: root });
          if (del.code !== 0) report.warnings.push(`Could not delete old evidence comment ${c.id}: ${del.stderr.trim()}`);
        }
        report.replaced = old.length;
        // No event fires for an artifact, so the gate cannot see it by itself. Run its check here,
        // with the base branch's gate settings, the same ones the CI gate uses.
        if (gate) {
          const verdict = checkPr({ slug, pr: number, gate, setStatus: true, cwd: root });
          report.gate = { state: verdict.state, reason: verdict.reason };
          if (verdict.status_error)
            report.warnings.push(
              `Could not update the "${gate.status_context}" status (${verdict.status_error}). Run the evidence-gate workflow again, or give the token permission to write commit statuses.`,
            );
        }
        log(`posted the "${artifactName}" pull request artifact on ${report.url}`);
        return report;
      } catch (err) {
        report.fallback = err.message;
        // Say it now: if the comment fails too, its error would hide this one.
        log(`warning: could not write a pull request artifact (${err.message}). Posting a comment instead.`);
        uploadedBody = err.uploaded ?? null;
      }
    }
    let commentMarkdown = uploadedBody ?? markdown;
    let commentAttachments = uploadedBody ? [] : attachments;
    if (commentAttachments.length) {
      // The comment uploads with `gh --attach`, which needs a newer gh than the artifact path.
      const attach = attachSupport(env);
      if (!attach.ok) {
        commentMarkdown = stripMedia(commentMarkdown, commentAttachments, attach.reason);
        commentAttachments = [];
        report.attach_skipped = attach.reason;
      }
    }
    return postComment({ root, slug, me, number, markdown: commentMarkdown, attachments: commentAttachments, dir, report, log });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function postBody({ root, number, markdown, attachments, dir, dryRun, report }) {
  const attachFlags = attachments.flatMap((a) => ["--attach", path.join(dir, a.name)]);
  const current = ghOk(["pr", "view", String(number), "--json", "body", "--jq", ".body"], { cwd: root });
  const section = `${START}\n${markdown}\n${END}`;
  const re = new RegExp(`${START}[\\s\\S]*?${END}`);
  const next = re.test(current) ? current.replace(re, () => section) : `${current.trimEnd()}\n\n${section}\n`;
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
  report.where = "body";
  report.unresolved = attachments.filter((a) => posted.includes(`./${a.name}`)).map((a) => a.name);
  return report;
}

function postComment({ root, slug, me, number, markdown, attachments, dir, report, log }) {
  const attachFlags = attachments.flatMap((a) => ["--attach", path.join(dir, a.name)]);
  fs.writeFileSync(path.join(dir, "body.md"), markdown);
  const old = listMarkerComments(slug, number, root).filter((c) => !me || c.login === me);
  const url = ghOk(["pr", "comment", String(number), "--body-file", path.join(dir, "body.md"), ...attachFlags], { cwd: root });
  const id = url.match(/issuecomment-(\d+)/)?.[1];
  report.where = "comment";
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
}

export { parseMarker };
