import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../lib/git.mjs";

/** @import { Manifest } from "../lib/types.d.ts" */

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CLI = `node "${path.join(KIT_ROOT, "bin", "evidence.mjs")}"`;

export async function readInput() {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  try {
    return JSON.parse(data || "{}");
  } catch {
    return {};
  }
}

export function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
}

/** State of the evidence for the repo at cwd, or null outside a repo. */
export function evidenceState(cwd) {
  const root = git(["rev-parse", "--show-toplevel"], cwd, { allowFail: true });
  if (!root) return null;
  const branch = git(["branch", "--show-current"], root, { allowFail: true }) || "detached";
  const head = git(["rev-parse", "HEAD"], root, { allowFail: true });
  const file = path.join(root, ".evidence", "branches", branch.replace(/[^A-Za-z0-9._-]/g, "_"), "manifest.json");
  let manifest = /** @type {Manifest | null} */ (null);
  try {
    manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // no evidence yet
  }
  const optedIn = fs.existsSync(path.join(root, ".evidence.json"));
  return { root, branch, head, manifest, optedIn };
}

/** True when a shell command line runs `gh pr create`. */
export function isPrCreate(command) {
  return /(^|[;&|(\s])gh\s+pr\s+create\b/.test(command ?? "");
}

export function isPush(command) {
  return /(^|[;&|(\s])git\s+push\b/.test(command ?? "");
}

/**
 * Is an entry still valid at HEAD? Yes when it was taken at HEAD, or when the
 * commits since then did not touch the files it covers (or, for entries that
 * name no files, did not change anything at all).
 */
export function isFresh(entry, head, root) {
  if (entry.head === head) return true;
  const args = ["diff", "--name-only", entry.head, head];
  if (entry.files?.length) args.push("--", ...entry.files);
  const changed = git(args, root, { allowFail: true });
  return changed !== null && changed === "";
}
