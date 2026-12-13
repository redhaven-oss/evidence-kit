import { run } from "./exec.mjs";
import { MARKER, parseMarker } from "./render.mjs";

function ghJson(args, cwd) {
  const res = run("gh", args, { cwd });
  if (res.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(res.stderr || res.stdout).trim()}`);
  return res.stdout.trim() ? JSON.parse(res.stdout) : null;
}

/** Evaluate the gate from already-fetched data. Pure, so it is easy to test. */
export function evaluate({ prHead, labels = [], body = "", comments = [], gate }) {
  if (gate.skip_label && labels.includes(gate.skip_label)) {
    return { ok: true, state: "success", reason: `Skipped: the PR has the "${gate.skip_label}" label.` };
  }
  const found = [];
  for (const c of comments) {
    const m = parseMarker(c.body);
    if (m) found.push({ ...m, where: "comment", url: c.html_url, at: c.created_at });
  }
  const inBody = parseMarker(body);
  if (inBody) found.push({ ...inBody, where: "body", url: null, at: "" });
  if (!found.length) return { ok: false, state: "failure", reason: "No evidence is posted. Run evidence-kit post." };

  // Prefer evidence for the current head; otherwise the newest one.
  const current = found.filter((f) => prHead && prHead.startsWith(f.head));
  const pick = current.length ? current[current.length - 1] : found.sort((a, b) => String(a.at).localeCompare(String(b.at)))[found.length - 1];

  if (gate.require_current && prHead && !prHead.startsWith(pick.head)) {
    return { ok: false, state: "failure", reason: `The evidence is for an older commit (${pick.head.slice(0, 7)}). The PR is at ${prHead.slice(0, 7)}.`, url: pick.url };
  }
  if (!pick.statuses.length) return { ok: false, state: "failure", reason: "The evidence has no claims.", url: pick.url };
  if (pick.statuses.includes("FAILED") && !gate.allow_failed) {
    const n = pick.statuses.filter((s) => s === "FAILED").length;
    return { ok: false, state: "failure", reason: `${n} ${n === 1 ? "claim" : "claims"} failed.`, url: pick.url };
  }
  const counts = {};
  for (const s of pick.statuses) counts[s] = (counts[s] ?? 0) + 1;
  const words = { PROVEN: "proven", MEASURED: "measured", "NOT-EVIDENCED": "not proven", SKIPPED: "not needed", FAILED: "failed" };
  const total = pick.statuses.length;
  const summary =
    counts.PROVEN === total
      ? total === 1
        ? "The claim is proven."
        : total === 2
          ? "Both claims are proven."
          : `All ${total} claims are proven.`
      : `Claims: ${Object.entries(counts)
          .map(([s, n]) => `${n} ${words[s] ?? s.toLowerCase()}`)
          .join(", ")}.`;
  return { ok: true, state: "success", reason: pick.statuses[0] === "SKIPPED" && total === 1 ? "No evidence is needed for this change." : summary, url: pick.url };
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
  const result = evaluate({
    prHead: prData.head.sha,
    labels: (prData.labels ?? []).map((l) => l.name),
    body: prData.body ?? "",
    comments: list,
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
