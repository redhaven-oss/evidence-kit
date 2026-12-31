import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./exec.mjs";

/** @import { Log } from "./types.d.ts" */

// open-capture lives inside the awesome-llm-apps monorepo. Pin one commit so an
// upstream change cannot silently break unattended agents. Bump deliberately.
export const OPEN_CAPTURE_REPO = "https://github.com/Shubhamsaboo/awesome-llm-apps.git";
export const OPEN_CAPTURE_SUBDIR = "plugins/open-capture";
export const OPEN_CAPTURE_COMMIT = "8d0e5935981dc6f65842d5c6c734ce42f6e47c75";

export function kitHome() {
  return process.env.EVIDENCE_KIT_HOME || path.join(os.homedir(), ".cache", "evidence-kit");
}

export function openCaptureDir() {
  if (process.env.OPEN_CAPTURE_DIR) return path.resolve(process.env.OPEN_CAPTURE_DIR);
  return path.join(kitHome(), "open-capture", OPEN_CAPTURE_COMMIT.slice(0, 12), OPEN_CAPTURE_SUBDIR);
}

/** Make sure the pinned open-capture checkout exists. Returns its directory. */
export function ensureOpenCapture({ log = /** @type {Log} */ (() => {}) } = {}) {
  const dir = openCaptureDir();
  const cli = path.join(dir, "src", "cli", "index.mjs");
  if (fs.existsSync(cli)) return dir;
  if (process.env.OPEN_CAPTURE_DIR) throw new Error(`OPEN_CAPTURE_DIR is set but ${cli} does not exist.`);
  const checkout = path.resolve(dir, "..", "..");
  log(`fetching open-capture ${OPEN_CAPTURE_COMMIT.slice(0, 7)} into ${checkout}`);
  fs.mkdirSync(checkout, { recursive: true });
  const steps = [
    ["init", "-q"],
    ["remote", "add", "origin", OPEN_CAPTURE_REPO],
    ["sparse-checkout", "set", OPEN_CAPTURE_SUBDIR],
    ["fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", OPEN_CAPTURE_COMMIT],
    ["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"],
  ];
  for (const args of steps) {
    const res = run("git", args, { cwd: checkout });
    if (res.code !== 0 && !(args[0] === "remote" && /already exists/.test(res.stderr))) {
      throw new Error(`Fetching open-capture failed at "git ${args.join(" ")}": ${res.stderr.trim()}`);
    }
  }
  if (!fs.existsSync(cli)) throw new Error(`open-capture checkout is missing ${cli}`);
  return dir;
}

/**
 * Run the open-capture CLI with --json and parse the result.
 * @param {string[]} args
 * @param {{ cwd?: string }} [opts]
 */
export function openCapture(args, { cwd } = {}) {
  const dir = ensureOpenCapture();
  const res = run(process.execPath, [path.join(dir, "src", "cli", "index.mjs"), ...args, "--json"], { cwd });
  let parsed = /** @type {any} */ (null);
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    // some commands print nothing parseable on failure
  }
  if (res.code !== 0) {
    const detail = parsed?.error ?? parsed?.errors ?? res.stderr.trim() ?? res.stdout.trim();
    throw new Error(`open-capture ${args[0]} failed: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
  return parsed;
}
