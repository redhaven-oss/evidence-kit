import { run } from "./exec.mjs";
import { MARKER, parseMarker, verdict } from "./render.mjs";

function ghJson(args, cwd) {
  const res = run("gh", args, { cwd });
  if (res.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(res.stderr || res.stdout).trim()}`);
  return res.stdout.trim() ? JSON.parse(res.stdout) : null;
}

/** @import { Gate } from "./types.d.ts" */

/**
 * Evaluate the evidence from already-fetched data. Pure, so it is easy to test. Missing or stale
 * evidence is "pending", not "failure": only a claim that was tested and failed is a failure.
 * @param {{ prHead?: string, labels?: string[], body?: string, comments?: any[], artifacts?: any[], artifactError?: string | null, gate: Partial<Gate> }} pr
 */
export function evaluate({ prHead, labels = [], body = "", comments = [], artifacts = [], artifactError = null, gate }) {
  if (gate.skip_label && labels.includes(gate.skip_label)) {
    return { ok: true, state: "success", reason: `Skipped: the PR has the "${gate.skip_label}" label.` };
  }
  const found = [];
  for (const c of comments) {
    const m = parseMarker(c.body);
    if (m) found.push({ ...m, where: "comment", url: c.html_url, at: c.created_at });
  }
  for (const a of artifacts) {
    const m = parseMarker(a.body);
    if (m) found.push({ ...m, where: "artifact", url: a.html_url ?? null, at: a.updated_at });
  }
  const inBody = parseMarker(body);
  if (inBody) found.push({ ...inBody, where: "body", url: null, at: "" });
  if (!found.length) {
    const reason = artifactError
      ? `No evidence is found. The check could not read pull request artifacts (${artifactError}).`
      : "No evidence is posted. Run evidence-kit post.";
    return { ok: false, state: "pending", reason: reason.slice(0, 139) };
  }

  // Prefer evidence for the current head; otherwise the newest one.
  const current = found.filter((f) => prHead?.startsWith(f.head));
  const byTime = (a, b) => String(a.at).localeCompare(String(b.at));
  const pick = current.length ? current.sort(byTime).at(-1) : found.sort(byTime).at(-1);

  if (gate.require_current && prHead && !prHead.startsWith(pick.head)) {
    return { ok: false, state: "pending", reason: `The evidence is for an older commit (${pick.head.slice(0, 7)}). The PR is at ${prHead.slice(0, 7)}.`, url: pick.url };
  }
  if (!pick.statuses.length) return { ok: false, state: "pending", reason: "The evidence has no claims.", url: pick.url };
  if (pick.statuses.includes("FAILED") && !gate.allow_failed) {
    const n = pick.statuses.filter((s) => s === "FAILED").length;
    return { ok: false, state: "failure", reason: `${n} ${n === 1 ? "claim" : "claims"} failed.`, url: pick.url };
  }
  if (gate.fail_on_test_failures && pick.test_failures > 0) {
    const n = pick.test_failures;
    return { ok: false, state: "failure", reason: `The test results have ${n} ${n === 1 ? "failure" : "failures"} on this pull request.`, url: pick.url };
  }
  const words = { PROVEN: pick.by ? "proven by a run" : "proven", MEASURED: "measured", "NOT-EVIDENCED": "not proven", SKIPPED: "not needed", FAILED: "failed" };
  const agentWords = { PROVEN: "reviewed by the agent", "NOT-EVIDENCED": "without clear evidence" };
  const counts = {};
  pick.statuses.forEach((s, i) => {
    const word = (pick.by?.[i] === "agent" && agentWords[s]) || (words[s] ?? s.toLowerCase());
    counts[word] = (counts[word] ?? 0) + 1;
  });
  const total = pick.statuses.length;
  const summary = pick.statuses.every((s) => s === "PROVEN")
    ? verdict(pick.statuses, pick.by).replaceAll("**", "")
    : `Claims: ${Object.entries(counts)
        .map(([word, n]) => `${n} ${word}`)
        .join(", ")}.`;
  return { ok: true, state: "success", reason: pick.statuses[0] === "SKIPPED" && total === 1 ? "No evidence is needed for this change." : summary, url: pick.url };
}

/**
 * Pull request artifacts that hold evidence, every version's newest copy. Reading them can fail (the
 * feature is in public preview, or the token cannot read it); the gate then goes on with comments.
 */
function listEvidenceArtifacts({ slug, pr, cwd, url }) {
  const res = run("gh", ["api", `repos/${slug}/pulls/${pr}/artifacts?commit_oid=all&per_page=100`, "--paginate", "--jq", ".[] | {name, body, updated_at}"], { cwd });
  if (res.code !== 0) {
    const status = (res.stderr || res.stdout).match(/HTTP \d{3}/)?.[0];
    return { artifacts: [], error: status ?? "an error" };
  }
  const artifacts = res.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((a) => a.body?.includes(MARKER))
    .map((a) => ({ ...a, html_url: url ?? null }));
  return { artifacts, error: null };
}

export function checkPr({ slug, pr, gate, setStatus = false, cwd }) {
  const prData = ghJson(["api", `repos/${slug}/pulls/${pr}`], cwd);
  const comments = run("gh", ["api", `repos/${slug}/issues/${pr}/comments`, "--paginate", "--jq", ".[] | {body, html_url, created_at}"], { cwd });
  if (comments.code !== 0) throw new Error(`Could not read PR comments: ${comments.stderr.trim()}`);
  const list = comments.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.body?.includes(MARKER));
  const { artifacts, error: artifactError } = listEvidenceArtifacts({ slug, pr, cwd, url: prData.html_url });
  const result = evaluate({
    prHead: prData.head.sha,
    labels: (prData.labels ?? []).map((l) => l.name),
    body: prData.body ?? "",
    comments: list,
    artifacts,
    artifactError,
    gate,
  });
  result.head = prData.head.sha;
  if (setStatus) {
    const args = [
      "api",
      "-X",
      "POST",
      `repos/${slug}/statuses/${prData.head.sha}`,
      "-f",
      `state=${result.state}`,
      "-f",
      `context=${gate.status_context}`,
      "-f",
      `description=${result.reason.slice(0, 139)}`,
    ];
    if (result.url) args.push("-f", `target_url=${result.url}`);
    const res = run("gh", args, { cwd });
    if (res.code !== 0) result.status_error = (res.stderr || res.stdout).trim();
  }
  return result;
}
