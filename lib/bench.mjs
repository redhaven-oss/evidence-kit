import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runShell, timeShell } from "./exec.mjs";
import { ensureWorktree, removeWorktree, shortSha } from "./git.mjs";
import { mask } from "./mask.mjs";
import { mannWhitney, pctChange, summarize } from "./stats.mjs";

/**
 * Extract a numeric metric from a command's stdout.
 * With a regex, the first capture group (or whole match) is used; otherwise
 * the last number printed.
 */
export function extractValue(stdout, regex) {
  if (regex) {
    const m = stdout.match(new RegExp(regex, "m"));
    if (!m) return NaN;
    return Number.parseFloat((m[1] ?? m[0]).replace(/,/g, ""));
  }
  const nums = stdout.match(/-?\d[\d,]*(?:\.\d+)?(?:e[+-]?\d+)?/gi);
  return nums ? Number.parseFloat(nums[nums.length - 1].replace(/,/g, "")) : NaN;
}

function runSetup(setup, cwd, env) {
  if (!setup) return null;
  const res = runShell(setup, { cwd, env, timeoutMs: 30 * 60_000 });
  if (res.code !== 0) {
    const tail = mask(res.output.split("\n").slice(-30).join("\n")).text;
    throw new Error(`Setup "${setup}" failed in ${cwd} (exit ${res.code}):\n${tail}`);
  }
  return Math.round(res.ms);
}

/**
 * Decide a status from the comparison.
 * expect: "lower" | "higher" | "same" | null
 */
export function verdict({ base, head, p, expect, minChange = 5, alpha = 0.05, unit }) {
  const delta = pctChange(base.median, head.median);
  const significant = p < alpha;
  // Plain sentences for the reviewer (references/writing.md); the p-value is in the technical details.
  const pct = `${Math.abs(delta).toFixed(1)}%`;
  const moved =
    Math.abs(delta) < 0.05 ? "The median did not change." : `The median went ${delta < 0 ? "down" : "up"} by ${pct}.`;
  const real = significant ? "The difference is statistically significant." : "The difference is not statistically significant.";
  if (!expect) {
    return { status: "MEASURED", reason: `${moved} ${real}` };
  }
  if (expect === "same") {
    if (Math.abs(delta) <= minChange) return { status: "PROVEN", reason: `${moved} The limit is ${minChange}%, so it stayed the same.` };
    return {
      status: significant ? "FAILED" : "NOT-EVIDENCED",
      reason: significant
        ? `${moved} That is more than the ${minChange}% limit.`
        : `${moved} ${real} Add more runs.`,
    };
  }
  const wantDown = expect === "lower";
  const movedRight = wantDown ? delta < 0 : delta > 0;
  if (movedRight && Math.abs(delta) >= minChange && significant) return { status: "PROVEN", reason: `${moved} ${real}` };
  if (!movedRight && Math.abs(delta) >= minChange && significant)
    return { status: "FAILED", reason: `${moved} That is the wrong direction.` };
  return {
    status: "NOT-EVIDENCED",
    reason: `${moved} ${real} The goal is ${minChange}% or more ${wantDown ? "lower" : "higher"}, with a significant difference.`,
  };
}

/**
 * Run an A/B benchmark: the same command in a worktree of the base commit and
 * a worktree of HEAD, interleaved (ABBA order) to cancel out machine drift.
 */
export function abBenchmark({
  root,
  baseSha,
  headSha,
  command,
  setup = null,
  runs = 10,
  warmup = 1,
  mode = "time", // "time" (wall clock of the command) or "value" (number it prints)
  valueRegex = null,
  unit = null,
  expect = null,
  minChange = 5,
  env = process.env,
  keep = false,
  copyFromHead = [],
  log = () => {},
}) {
  const sides = {
    base: { sha: baseSha, dir: ensureWorktree(baseSha, root, "base"), samples: [] },
    head: { sha: headSha, dir: ensureWorktree(headSha, root, "head"), samples: [] },
  };
  try {
    // A benchmark script added in this PR does not exist on base; copy it over
    // so both sides run the same harness against their own code.
    for (const file of copyFromHead) {
      const shown = spawnSync("git", ["show", `${headSha}:${file}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
      if (shown.status !== 0) throw new Error(`${file} is not committed at HEAD.`);
      const dest = path.join(sides.base.dir, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, shown.stdout);
    }
    for (const [name, side] of Object.entries(sides)) {
      log(`setup ${name} (${shortSha(side.sha)})`);
      side.setup_ms = runSetup(setup, side.dir, env);
    }
    const once = (side) => {
      const r = timeShell(command, { cwd: side.dir, env, captureStdout: mode === "value", timeoutMs: 30 * 60_000 });
      if (r.code !== 0) {
        const tail = mask(r.stderr.split("\n").slice(-20).join("\n")).text;
        throw new Error(`Benchmark command failed in ${side.dir} (exit ${r.code}):\n${tail}`);
      }
      if (mode === "value") {
        const v = extractValue(r.stdout, valueRegex);
        if (!Number.isFinite(v)) throw new Error(`Could not read a number from the benchmark output in ${side.dir}.`);
        return v;
      }
      return r.ms;
    };
    for (let i = 0; i < warmup; i++) {
      once(sides.base);
      once(sides.head);
    }
    for (let i = 0; i < runs; i++) {
      const order = i % 2 === 0 ? ["base", "head"] : ["head", "base"];
      for (const name of order) sides[name].samples.push(once(sides[name]));
      log(`run ${i + 1}/${runs}`);
    }
  } finally {
    if (!keep) {
      removeWorktree(sides.base.dir, root);
      removeWorktree(sides.head.dir, root);
    }
  }
  const base = summarize(sides.base.samples);
  const head = summarize(sides.head.samples);
  const { p } = mannWhitney(sides.base.samples, sides.head.samples);
  const resolvedUnit = unit ?? (mode === "time" ? "ms" : "");
  const v = verdict({ base, head, p, expect, minChange, unit: resolvedUnit });
  return {
    status: v.status,
    reason: v.reason,
    data: {
      command,
      setup,
      mode,
      unit: resolvedUnit,
      runs,
      warmup,
      expect,
      min_change: minChange,
      copied_from_head: copyFromHead,
      base: { sha: baseSha, ...base, samples: sides.base.samples },
      head: { sha: headSha, ...head, samples: sides.head.samples },
      delta_pct: pctChange(base.median, head.median),
      p_value: p,
      machine: machineInfo(),
    },
  };
}

function machineInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    ci: Boolean(process.env.CI),
  };
}
