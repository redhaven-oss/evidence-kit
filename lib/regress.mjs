import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runShell, shellQuote } from "./exec.mjs";
import { ensureWorktree, git, removeWorktree } from "./git.mjs";
import { mask } from "./mask.mjs";
import { watchResults } from "./results.mjs";
import { cleanTerminal, truncateLines } from "./transcript.mjs";


/** Build the test command: {files} is replaced, otherwise files are appended. */
export function buildTestCommand(template, files) {
  const list = files.map(shellQuote).join(" ");
  if (template.includes("{files}")) return template.replace("{files}", list);
  return files.length ? `${template} ${list}` : template;
}

function tail(output, lines = 40, paths = {}) {
  const cleaned = cleanTerminal(output);
  return truncateLines(mask(cleaned, { paths }).text, lines).text;
}

/**
 * Prove a bug fix: the new/changed tests fail on the base commit and pass on
 * HEAD. The test files are taken from HEAD and copied into a base worktree, so
 * the base run uses the new tests against the old code.
 *
 * Status:
 *  - base fails, head passes -> PROVEN
 *  - head fails              -> FAILED
 *  - both pass               -> NOT-EVIDENCED (the test does not catch the bug)
 *
 * With `resultsFile`, also returns `results`: what each run wrote there ({ base, head }, null
 * for a run that did not write it), and `resultsError` when a run wrote a file that cannot be read.
 */
export function regressionCheck({
  root,
  baseSha,
  testCommand,
  testFiles,
  setup = null,
  headInPlace = true,
  resultsFile = null,
  env = process.env,
  keep = false,
  log = () => {},
}) {
  if (!testCommand) throw new Error("No test command. Pass --test-cmd or set \"test\" in .evidence.json.");
  if (!testFiles?.length) throw new Error("Pass the test file(s) that reproduce the bug with --tests.");
  const headSha = git(["rev-parse", "HEAD"], root);
  const baseDir = ensureWorktree(baseSha, root, "base");
  const headDir = headInPlace ? root : ensureWorktree(headSha, root, "head");
  const command = buildTestCommand(testCommand, testFiles);
  try {
    // Bring HEAD's version of each test file into the base worktree.
    for (const file of testFiles) {
      const shown = spawnSync("git", ["show", `${headSha}:${file}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
      if (shown.status !== 0) throw new Error(`${file} is not committed at HEAD. Commit the test first.`);
      const dest = path.join(baseDir, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, shown.stdout);
    }
    const sides = {};
    const results = {};
    let resultsError = null;
    for (const [name, dir] of [
      ["base", baseDir],
      ["head", headDir],
    ]) {
      if (setup && !(name === "head" && headInPlace)) {
        log(`setup ${name}`);
        const s = runShell(setup, { cwd: dir, env, timeoutMs: 30 * 60_000 });
        if (s.code !== 0) throw new Error(`Setup failed in ${dir} (exit ${s.code}):\n${tail(s.output, 30)}`);
      }
      log(`test ${name}`);
      const read = resultsFile ? watchResults(dir, resultsFile) : () => null;
      const r = runShell(command, { cwd: dir, env, timeoutMs: 30 * 60_000 });
      try {
        results[name] = read(r.code);
      } catch (err) {
        resultsError ??= err; // the check itself still counts
      }
      const paths = { [baseDir]: "<base>", [root]: "." };
      if (!headInPlace) paths[headDir] = "<head>";
      sides[name] = { exit: r.code, ms: Math.round(r.ms), output: tail(r.output, 40, paths) };
    }
    const baseFailed = sides.base.exit !== 0;
    const headPassed = sides.head.exit === 0;
    let status;
    let reason;
    if (!headPassed) {
      status = "FAILED";
      reason = "The tests fail on this pull request.";
    } else if (baseFailed) {
      status = "PROVEN";
      reason = "The new test fails on the base branch and passes on this pull request.";
    } else {
      status = "NOT-EVIDENCED";
      reason = "The test also passes on the base branch. So it does not show the bug.";
    }
    return {
      status,
      reason,
      results,
      resultsError,
      data: { command, test_files: testFiles, base: { sha: baseSha, ...sides.base }, head: { sha: headSha, ...sides.head } },
    };
  } finally {
    if (!keep) {
      removeWorktree(baseDir, root);
      if (!headInPlace) removeWorktree(headDir, root);
    }
  }
}
