import fs from "node:fs";
import path from "node:path";
import { git } from "./git.mjs";

export const CONFIG_FILE = ".evidence.json";

/** @import { Config, Gate } from "./types.d.ts" */

/** @type {Config} */
export const DEFAULTS = {
  base: "main",
  // How the agent starts the app for UI evidence. All optional.
  app: {
    start: null, // e.g. "npm run dev -- --port $PORT"
    url: null, // e.g. "http://localhost:$PORT"
    ready: null, // URL to poll until it answers, defaults to url
    port: 3000,
    credentials_file: null, // path to a JSON file with test-user credentials (never values)
  },
  // Extra globs that count as UI files for this repo.
  ui_globs: [],
  // Shell commands. setup runs once in each worktree before tests or benchmarks.
  setup: null, // e.g. "npm ci"
  test: null, // e.g. "npx vitest run" (files are appended)
  // The Playwright JSON or JUnit XML file that the test command writes. See references/results.md.
  test_results: null, // e.g. "test-results/results.json"
  // Named benchmarks the agent can run A/B. See references/benchmark.md.
  benchmarks: [],
  media: {
    max_mb: 10, // GitHub free-plan video attachment limit
    width: 1280,
    fps: 30,
  },
  post: {
    // "artifact": a pull request artifact (GitHub public preview), with a comment
    // as the fallback when the repo cannot take one; "comment"; or "body".
    target: "artifact",
    artifact_name: "Evidence",
  },
  gate: {
    require_current: true, // evidence must be for the PR's head commit
    allow_failed: false, // a FAILED claim turns the status red
    fail_on_test_failures: false, // failures in the test results on this branch turn it red too
    skip_label: "no-evidence",
    status_context: "evidence",
  },
  transcript: {
    max_lines: 200,
  },
};

function merge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) return over ?? base;
  if (typeof base !== "object" || base === null) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = typeof v === "object" && v !== null && !Array.isArray(v) ? merge(base[k] ?? {}, v) : v;
  }
  return out;
}

/** @returns {Config & { _file: string | null }} */
export function loadConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return { ...structuredClone(DEFAULTS), _file: null };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${err.message}`);
  }
  return { ...merge(structuredClone(DEFAULTS), parsed), _file: file };
}

/**
 * The gate settings of the base branch, the same ones the CI gate trusts, so a
 * PR cannot loosen its own gate. Falls back to the given config when the base
 * branch has no readable .evidence.json.
 * @param {string} root
 * @param {Config} config
 * @returns {Gate}
 */
export function baseGateConfig(root, config) {
  const text = git(["show", `origin/${config.base}:${CONFIG_FILE}`], root, { allowFail: true });
  if (text === null) return config.gate;
  try {
    return merge(structuredClone(DEFAULTS), JSON.parse(text)).gate;
  } catch {
    return config.gate;
  }
}
