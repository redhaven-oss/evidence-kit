import fs from "node:fs";
import path from "node:path";
import { currentBranch, headSha } from "./git.mjs";

/** @import { Entry, Manifest } from "./types.d.ts" */

export const STATUSES = ["PROVEN", "FAILED", "NOT-EVIDENCED", "MEASURED", "SKIPPED"];
/** What `set --status` may choose for a measured entry, by the status the run gave. An agent may lower a result, never improve it. */
export const SET_AFTER_RUN = {
  PROVEN: ["PROVEN", "NOT-EVIDENCED", "FAILED"],
  MEASURED: ["MEASURED", "NOT-EVIDENCED", "FAILED"],
  "NOT-EVIDENCED": ["NOT-EVIDENCED", "FAILED"],
  FAILED: ["FAILED"],
};
export const KINDS = [
  "video",
  "screenshots",
  "benchmark",
  "regression",
  "cli",
  "api",
  "migration",
  "build",
  "test",
  "none",
];

export function evidenceDir(root) {
  return path.join(root, ".evidence");
}

export function branchDir(root, branch = currentBranch(root)) {
  return path.join(evidenceDir(root), "branches", branch.replace(/[^A-Za-z0-9._-]/g, "_"));
}

export function manifestPath(root, branch) {
  return path.join(branchDir(root, branch), "manifest.json");
}

export function slug(s) {
  return (
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "entry"
  );
}

/**
 * @param {string} root
 * @param {string} [branch]
 * @returns {Manifest | null}
 */
export function loadManifest(root, branch) {
  const file = manifestPath(root, branch);
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed.version !== 1) throw new Error(`Unsupported manifest version ${parsed.version} in ${file}`);
  return parsed;
}

export function saveManifest(root, manifest, branch) {
  const file = manifestPath(root, branch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return file;
}

/** @returns {Manifest} */
export function newManifest(root, { baseRef, baseSha }) {
  return {
    version: 1,
    branch: currentBranch(root),
    base: { ref: baseRef, sha: baseSha },
    head: headSha(root),
    updated_at: new Date().toISOString(),
    entries: [],
  };
}

/**
 * Add or replace an entry (matched by id). Sets the entry's head to HEAD, unless
 * the entry names the commit that its evidence is from.
 * A "none" entry clears every other entry and vice versa.
 * @param {string} root
 * @param {Partial<Entry> & { kind: string, claim: string, status: string }} entry
 * @param {{ baseRef: string, baseSha: string }} base
 */
export function upsertEntry(root, entry, { baseRef, baseSha }) {
  if (!KINDS.includes(entry.kind)) throw new Error(`Unknown kind "${entry.kind}". Expected one of ${KINDS.join(", ")}.`);
  if (!STATUSES.includes(entry.status)) throw new Error(`Unknown status "${entry.status}".`);
  if (!entry.claim?.trim()) throw new Error("Every entry needs a claim.");
  const manifest = loadManifest(root) ?? newManifest(root, { baseRef, baseSha });
  const head = headSha(root);
  const full = {
    id: entry.id || slug(`${entry.kind}-${entry.claim}`),
    files: [],
    media: [],
    data: {},
    head,
    ...entry,
    created_at: new Date().toISOString(),
  };
  let entries = manifest.entries.filter((e) => e.id !== full.id);
  if (full.kind === "none") entries = [];
  else entries = entries.filter((e) => e.kind !== "none");
  entries.push(full);
  manifest.entries = entries;
  manifest.head = head;
  manifest.base = { ref: baseRef, sha: baseSha };
  manifest.updated_at = new Date().toISOString();
  saveManifest(root, manifest);
  return full;
}

export function removeEntry(root, id) {
  const manifest = loadManifest(root);
  if (!manifest) return false;
  const before = manifest.entries.length;
  manifest.entries = manifest.entries.filter((e) => e.id !== id);
  manifest.updated_at = new Date().toISOString();
  saveManifest(root, manifest);
  return manifest.entries.length !== before;
}

/** Copy a media file into the branch's evidence dir so it survives cleanup. */
export function stashMedia(root, src, name) {
  const dir = path.join(branchDir(root), "media");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name || path.basename(src));
  if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
  return dest;
}
