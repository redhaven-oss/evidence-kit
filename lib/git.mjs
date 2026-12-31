import fs from "node:fs";
import path from "node:path";
import { run } from "./exec.mjs";

/**
 * @overload
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
/**
 * @overload
 * @param {string[]} args
 * @param {string | undefined} cwd
 * @param {{ allowFail: true }} opts
 * @returns {string | null}
 */
/**
 * @param {string[]} args
 * @param {string} [cwd]
 * @param {{ allowFail?: boolean }} [opts]
 */
export function git(args, cwd, { allowFail = false } = {}) {
  const res = run("git", args, { cwd });
  if (res.code !== 0 && !allowFail) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }
  return res.code === 0 ? res.stdout.trim() : null;
}

export function repoRoot(cwd = process.cwd()) {
  const root = git(["rev-parse", "--show-toplevel"], cwd, { allowFail: true });
  if (!root) throw new Error("Not inside a git repository.");
  return root;
}

export function headSha(cwd) {
  return git(["rev-parse", "HEAD"], cwd);
}

export function currentBranch(cwd) {
  return git(["branch", "--show-current"], cwd, { allowFail: true }) || "detached";
}

export function shortSha(sha) {
  return (sha || "").slice(0, 7);
}

/** Resolve a ref, preferring origin/<base> over a local branch of the same name. */
export function resolveRef(ref, cwd) {
  for (const candidate of [`origin/${ref}`, ref]) {
    const sha = git(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], cwd, { allowFail: true });
    if (sha) return { ref: candidate, sha };
  }
  throw new Error(`Cannot resolve base ref "${ref}". Fetch it first (git fetch origin ${ref}).`);
}

/** The commit the PR diff is taken against: merge-base of base and HEAD. */
export function mergeBase(baseRef, cwd) {
  const { ref, sha } = resolveRef(baseRef, cwd);
  const mb = git(["merge-base", sha, "HEAD"], cwd, { allowFail: true }) || sha;
  return { ref, sha: mb };
}

export function changedFiles(baseSha, cwd) {
  const out = git(["diff", "--name-only", `${baseSha}...HEAD`], cwd, { allowFail: true }) ?? "";
  return out.split("\n").filter(Boolean);
}

export function diffText(baseSha, cwd, maxBytes = 400_000) {
  const out = git(["diff", "--unified=0", `${baseSha}...HEAD`], cwd, { allowFail: true }) ?? "";
  return out.length > maxBytes ? out.slice(0, maxBytes) : out;
}

export function commitMessages(baseSha, cwd) {
  return git(["log", "--format=%s%n%b", `${baseSha}..HEAD`], cwd, { allowFail: true }) ?? "";
}

/** Files changed between two commits, limited to `paths` when given. */
export function filesChangedBetween(fromSha, toSha, paths, cwd) {
  const args = ["diff", "--name-only", fromSha, toSha];
  if (paths?.length) args.push("--", ...paths);
  const out = git(args, cwd, { allowFail: true });
  if (out === null) return null; // unknown object: history rewritten
  return out.split("\n").filter(Boolean);
}

export function isAncestor(sha, ofSha, cwd) {
  const res = run("git", ["merge-base", "--is-ancestor", sha, ofSha], { cwd });
  return res.code === 0;
}

/**
 * Create (or reuse) a detached worktree for `sha` under .evidence/worktrees.
 * Returns its absolute path.
 */
export function ensureWorktree(sha, root, label) {
  const dir = path.join(root, ".evidence", "worktrees", `${label}-${shortSha(sha)}`);
  if (fs.existsSync(path.join(dir, ".git"))) {
    const at = git(["rev-parse", "HEAD"], dir, { allowFail: true });
    if (at === sha) return dir;
    removeWorktree(dir, root);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(["worktree", "add", "--detach", "--force", dir, sha], root);
  return dir;
}

export function removeWorktree(dir, root) {
  git(["worktree", "remove", "--force", dir], root, { allowFail: true });
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  git(["worktree", "prune"], root, { allowFail: true });
}

/** Write `file` as it is in commit `sha` into the worktree `dir`. Returns false when the commit does not have it. */
export function takeFile(sha, file, dir) {
  return git(["--literal-pathspecs", "checkout", sha, "--", file], dir, { allowFail: true }) !== null;
}

/** owner/repo from the origin remote, or null. */
export function originSlug(cwd) {
  const url = git(["remote", "get-url", "origin"], cwd, { allowFail: true });
  if (!url) return null;
  const m = url.match(/github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}
