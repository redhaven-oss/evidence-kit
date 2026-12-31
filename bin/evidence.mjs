#!/usr/bin/env node
// evidence-kit: attach review-ready evidence to pull requests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { abBenchmark } from "../lib/bench.mjs";
import { classify } from "../lib/classify.mjs";
import { baseGateConfig, loadConfig, CONFIG_FILE } from "../lib/config.mjs";
import { run, runShell, shellQuote, which } from "../lib/exec.mjs";
import { checkPr } from "../lib/gate.mjs";
import {
  changedFiles,
  commitMessages,
  ensureWorktree,
  git,
  headSha,
  mergeBase,
  originSlug,
  removeWorktree,
  repoRoot,
} from "../lib/git.mjs";
import { renderHtml } from "../lib/html.mjs";
import { loadManifest, manifestPath, newManifest, removeEntry, saveManifest, stashMedia, upsertEntry, branchDir, SET_AFTER_RUN, STATUSES } from "../lib/manifest.mjs";
import { fitVideo, isVideo } from "../lib/media.mjs";
import { ensureOpenCapture, openCaptureDir, OPEN_CAPTURE_COMMIT } from "../lib/opencapture.mjs";
import { attachSupport, postEvidence } from "../lib/post.mjs";
import { regressionCheck } from "../lib/regress.mjs";
import { entryWarnings } from "../lib/prose.mjs";
import { claimFromTests, dirLabels, findTest, readResults, resultsSide, storeResults, watchResults } from "../lib/results.mjs";
import { renderManifest } from "../lib/render.mjs";
import { captureTranscript } from "../lib/transcript.mjs";

/** @import { OptionValues, Results, ResultsSide, TestRun } from "../lib/types.d.ts" */

const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const log = (msg) => process.stderr.write(`evidence-kit: ${msg}\n`);

const HELP = `evidence-kit — attach review-ready evidence to pull requests

Usage: evidence-kit <command> [options]

Planning
  classify [--base B] [--json]          Suggest evidence kinds from the diff
  status [--json]                        Show the evidence recorded for this branch
  doctor                                 Check gh, ffmpeg, Playwright and open-capture

Recording evidence (each adds one entry to .evidence/)
  bench   --claim C --cmd CMD | --name NAME [--setup CMD] [--runs 10] [--warmup 1]
          [--mode time|value] [--value-regex RE] [--unit U] [--expect lower|higher|same]
          [--min-change 5] [--copy new/bench.mjs]
                                         A/B benchmark: base vs. this branch
  regress --claim C --tests a,b [--test-cmd CMD] [--setup CMD] [--isolate-head]
                                         New test fails on base, passes here
  run     --kind cli|api|migration|build|test --claim C [--expect-exit 0]
          [--expect-output RE] [--scope all|some] -- <command>
                                         Transcript of a command
  results --file F [--base-file F] [--scope all|some] [--commit SHA] [--base-commit SHA]
                                         Import the full test results (Playwright JSON or JUnit
                                         XML). regress and run --kind test do this themselves
                                         when .evidence.json names the file in "test_results"
  results --claim C --test NAME [--test NAME2] [--fails-on-base]
                                         Take a claim's status from named tests in the results.
                                         --fails-on-base (a bug fix): they must fail on the base
  ui install [--with-deps]               Install Chromium for the repo's own Playwright, or
                                         Playwright + Chromium into .evidence/tools if it has none
  ui record --flow FILE --url URL --claim C [--name N] [--viewport 1440x900]
          [--storage-state FILE] [--accent #hex]
                                         Headless recording rendered by open-capture
  ui shots --url URL --claim C [--widths 375,768,1440] [--name SCREEN]
          [--role before|after] [--flow FILE] [--full-page]
                                         Screenshots (before/after or per width)
  media   --kind video|screenshots --claim C --file F [--file F2] [--status S]
                                         Attach media you produced another way
  none    --reason R                     Record that this change needs no evidence

Managing entries
  set <id> --status S [--reason R]... [--notes N]
                                         What the evidence shows; give --reason once per
                                         step for a numbered list. When a run gave the
                                         status, set can lower it but not improve it
  remove <id>
  worktree base|head [--setup CMD]       Create a worktree (e.g. to run the base app)
  clean                                  Remove worktrees and this branch's evidence

Publishing
  render [--out FILE]                    Print the Evidence markdown
  render --html FILE                     Write one HTML file with the media embedded and the
                                         full test list. It opens offline
  post [--pr N] [--target artifact|comment|body] [--dry-run]
                                         Post or refresh the Evidence on the PR
  check [--pr N] [--repo O/R] [--set-status]
                                         Check that current evidence is posted; exits 1 if not.
                                         With --set-status, report it as the "evidence"
                                         status (pending when missing or stale, failure for
                                         a failed claim); exits 1 only if it cannot be set
  init [--ci] [--with-agent] [--agent claude|codex] [--force]
                                         Add .evidence.json, .gitignore entry, .claude/settings.json
                                         (enables the plugin), the rule in AGENTS.md; --ci adds the
                                         evidence status workflow, --with-agent the agent workflow

Common options: --base BRANCH (default from .evidence.json, else main), --files a,b
(the files a claim covers, used for staleness), --id ID, --rerun CMD, --json`;

const COMMON = /** @type {const} */ ({
  base: { type: "string" },
  claim: { type: "string" },
  files: { type: "string" },
  id: { type: "string" },
  rerun: { type: "string" },
  notes: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
});

/**
 * @template {import("node:util").ParseArgsOptionsConfig} const T
 * @param {string[]} argv
 * @param {T} options
 * @returns {{ values: OptionValues<typeof COMMON & T>, positionals: string[] }}
 */
function parse(argv, options) {
  return /** @type {any} */ (parseArgs({ args: argv, options: { ...COMMON, ...options }, allowPositionals: true, strict: true }));
}

function list(s) {
  return s ? s.split(",").map((x) => x.trim()).filter(Boolean) : [];
}

function out(obj, json) {
  if (json) process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
  else if (typeof obj === "string") process.stdout.write(obj.endsWith("\n") ? obj : obj + "\n");
  else process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

function context(values) {
  const root = repoRoot();
  const config = loadConfig(root);
  const baseName = values.base ?? config.base;
  const base = mergeBase(baseName, root);
  return { root, config, baseRef: base.ref, baseSha: base.sha };
}

function requireClaim(values) {
  if (!values.claim) throw new Error("--claim is required: one sentence a reviewer could check, e.g. \"Export of 100k rows takes under 1.5 s\".");
  return values.claim;
}

/** Marks an entry whose status a run gave. `set` compares with run_status, so an agent can undo its own downgrade. */
const measured = (result) => ({ source: "run", run_status: result.status });

function addEntry(ctx, entry, values) {
  const saved = upsertEntry(
    ctx.root,
    {
      ...entry,
      ...(values.id ? { id: values.id } : {}),
      ...(values.rerun ? { rerun: values.rerun } : {}),
      ...(values.notes ? { notes: values.notes } : {}),
      files: entry.files ?? list(values.files),
    },
    { baseRef: ctx.baseRef, baseSha: ctx.baseSha },
  );
  log(`${saved.status} — ${saved.claim} [${saved.id}]`);
  warnProse([saved]);
  return saved;
}

/** Put test results into the manifest, and say which claims they changed. */
function saveResults(ctx, sides, { merge = false } = {}) {
  const manifest = loadManifest(ctx.root) ?? newManifest(ctx.root, ctx);
  const before = new Map(manifest.entries.map((e) => [e.id, e.status]));
  const linked = storeResults(manifest, sides, { merge });
  manifest.head = headSha(ctx.root);
  manifest.base = { ref: ctx.baseRef, sha: ctx.baseSha };
  manifest.updated_at = new Date().toISOString();
  saveManifest(ctx.root, manifest);
  for (const e of linked) log(`updated from the test results: ${before.get(e.id)} → ${e.status} [${e.id}]`);
  return /** @type {Results & { head: ResultsSide }} */ (manifest.results);
}

/** "Tests: 120 passed, 1 failed, …" for one side of the results. */
function countTests(side) {
  if (!side.tests.length) return "no tests ran";
  const n = (st) => side.tests.filter((t) => t.status === st).length;
  return `${n("passed")} passed, ${n("failed")} failed, ${n("flaky")} passed on retry, ${n("skipped")} skipped`;
}

/**
 * The results that a test run of evidence-kit wrote. Missing ones are fine; an unreadable file is an error.
 * @param {ReturnType<typeof context>} ctx
 * @param {{ head?: TestRun | null, base?: TestRun | null }} runs
 * @param {{ scope: string | null, error?: Error | null }} opts
 */
function saveRunResults(ctx, { head, base }, { scope, error = null }) {
  const file = ctx.config.test_results;
  if (error) throw new Error(`The check is recorded, but its test results are not. ${error.message}`);
  if (!head) return file && log(`no test results: the test command did not write ${file} on this branch`);
  const side = (read, commit) => read && resultsSide(read, { commit, scope, origin: "run" });
  const results = saveResults(ctx, { base: side(base, ctx.baseSha), head: side(head, headSha(ctx.root)) }, { merge: true });
  log(`test results for this branch: ${countTests(results.head)}`);
}

function parseScope(scope) {
  if (scope && !["all", "some"].includes(scope)) throw new Error("--scope must be all or some.");
  return scope ?? null;
}

/** Print the writing-rule warnings for entries (references/writing.md). Never blocks. */
function warnProse(entries) {
  let any = false;
  for (const e of entries) {
    for (const w of entryWarnings(e)) {
      log(`writing [${e.id}] ${w}`);
      any = true;
    }
  }
  if (any) log("The evidence is for a reviewer who has not read the code. See skills/prove-pr/references/writing.md.");
}

/** @type {Record<string, (argv: string[]) => Promise<void>>} */
const commands = {
  async classify(argv) {
    const { values } = parse(argv, { title: { type: "string" }, body: { type: "string" } });
    const ctx = context(values);
    const files = changedFiles(ctx.baseSha, ctx.root);
    const text = [values.title, values.body, commitMessages(ctx.baseSha, ctx.root)].filter(Boolean).join("\n");
    const result = classify({ files, text, uiGlobs: ctx.config.ui_globs, benchmarks: ctx.config.benchmarks });
    const report = { base: { ref: ctx.baseRef, sha: ctx.baseSha }, changed: files.length, ...result };
    if (values.json) return out(report, true);
    const lines = [`Base ${ctx.baseRef} @ ${ctx.baseSha.slice(0, 7)}, ${files.length} changed file(s).`, "Suggested evidence:"];
    for (const s of result.suggestions) lines.push(`  - ${s.kind}: ${s.reason}${s.files.length ? ` (${s.files.slice(0, 5).join(", ")}${s.files.length > 5 ? ", …" : ""})` : ""}`);
    out(lines.join("\n"));
  },

  async status(argv) {
    const { values } = parse(argv, {});
    const root = repoRoot();
    const manifest = loadManifest(root);
    if (!manifest) return out(values.json ? { entries: [] } : "No evidence recorded for this branch yet.", values.json);
    const head = headSha(root);
    if (values.json) return out({ ...manifest, current_head: head, path: manifestPath(root) }, true);
    const lines = [`Evidence for ${manifest.branch} (head ${manifest.head.slice(0, 7)}${manifest.head === head ? "" : `, HEAD is now ${head.slice(0, 7)}`}):`];
    for (const e of manifest.entries) lines.push(`  [${e.id}] ${e.status} ${e.kind}: ${e.claim}${e.head !== head ? " (older commit)" : ""}`);
    for (const [name, side] of Object.entries(manifest.results ?? {})) lines.push(`  Test results, ${name} ${side.commit.slice(0, 7)}: ${countTests(side)}`);
    out(lines.join("\n"));
  },

  async doctor(argv) {
    const { values } = parse(argv, {});
    const checks = [];
    const add = (name, ok, detail) => checks.push({ name, ok, detail });
    add("node >= 22", Number(process.versions.node.split(".")[0]) >= 22, process.version);
    add("git", Boolean(which("git")), which("git") ?? "missing");
    const ghPath = which("gh");
    if (ghPath) {
      const s = attachSupport();
      add("gh --attach", s.ok, s.ok ? `gh ${s.version}` : s.reason);
      const auth = run("gh", ["auth", "status"]);
      add("gh auth", auth.code === 0, auth.code === 0 ? "logged in" : (auth.stderr || auth.stdout).trim().split("\n")[0]);
    } else add("gh", false, "missing — install GitHub CLI 2.99+");
    add("ffmpeg/ffprobe", Boolean(which("ffmpeg") && which("ffprobe")), which("ffmpeg") ? "found" : "missing (needed for video)");
    const ocOk = fs.existsSync(path.join(openCaptureDir(), "src", "cli", "index.mjs"));
    add("open-capture", ocOk, ocOk ? `${openCaptureDir()} (pinned ${OPEN_CAPTURE_COMMIT.slice(0, 7)})` : "not fetched yet (fetched on first UI recording, or run `evidence-kit doctor --fetch`)");
    try {
      const root = repoRoot();
      const { loadPlaywright } = await import("../lib/ui.mjs");
      const pw = await loadPlaywright(root).catch((e) => ({ error: e.message }));
      if (pw.error) add("playwright", false, pw.error);
      else add("playwright", pw.browser, pw.browser ? pw.from : `${pw.from}, but its Chromium is not installed (run evidence-kit ui install)`);
      add(CONFIG_FILE, fs.existsSync(path.join(root, CONFIG_FILE)), fs.existsSync(path.join(root, CONFIG_FILE)) ? "found" : "missing (run /evidence-kit:setup in Claude Code, or evidence-kit init)");
    } catch {
      add("git repository", false, "not inside a git repository");
    }
    if (values.json) return out(checks, true);
    out(checks.map((c) => `${c.ok ? "ok  " : "MISS"} ${c.name}: ${c.detail}`).join("\n"));
  },

  async bench(argv) {
    const { values } = parse(argv, {
      name: { type: "string" },
      cmd: { type: "string" },
      setup: { type: "string" },
      runs: { type: "string" },
      warmup: { type: "string" },
      mode: { type: "string" },
      "value-regex": { type: "string" },
      unit: { type: "string" },
      expect: { type: "string" },
      "min-change": { type: "string" },
      copy: { type: "string" },
      keep: { type: "boolean" },
    });
    const ctx = context(values);
    const preset = values.name ? ctx.config.benchmarks.find((b) => b.name === values.name) : null;
    if (values.name && !preset) throw new Error(`No benchmark named "${values.name}" in ${CONFIG_FILE}.`);
    const opt = (k, fallback) => values[k] ?? preset?.[k.replace("-", "_")] ?? fallback;
    const command = values.cmd ?? preset?.cmd;
    if (!command) throw new Error("Pass --cmd or --name of a benchmark from .evidence.json.");
    const expect = opt("expect", null);
    if (expect && !["lower", "higher", "same"].includes(expect)) throw new Error("--expect must be lower, higher or same.");
    const mode = opt("mode", "time");
    if (!["time", "value"].includes(mode)) throw new Error("--mode must be time or value.");
    const result = abBenchmark({
      root: ctx.root,
      baseSha: ctx.baseSha,
      headSha: headSha(ctx.root),
      command,
      setup: opt("setup", ctx.config.setup),
      runs: Number(opt("runs", 10)),
      warmup: Number(opt("warmup", 1)),
      mode,
      valueRegex: opt("value-regex", null),
      unit: opt("unit", null),
      expect,
      minChange: Number(opt("min-change", 5)),
      keep: values.keep,
      copyFromHead: list(values.copy ?? preset?.copy?.join(",")),
      log,
    });
    const claim = values.claim ?? preset?.claim ?? requireClaim(values);
    const saved = addEntry(ctx, { kind: "benchmark", claim, ...result, ...measured(result), files: list(values.files ?? preset?.files?.join(",")) }, values);
    out(values.json ? saved : `${saved.status}: ${saved.reason}`, values.json);
  },

  async regress(argv) {
    const { values } = parse(argv, {
      tests: { type: "string" },
      "test-cmd": { type: "string" },
      setup: { type: "string" },
      "isolate-head": { type: "boolean" },
      keep: { type: "boolean" },
    });
    const ctx = context(values);
    const claim = requireClaim(values);
    const tests = list(values.tests);
    const { results, resultsError, ...result } = regressionCheck({
      root: ctx.root,
      baseSha: ctx.baseSha,
      testCommand: values["test-cmd"] ?? ctx.config.test,
      testFiles: tests,
      setup: values.setup ?? ctx.config.setup,
      headInPlace: !values["isolate-head"],
      resultsFile: ctx.config.test_results,
      keep: values.keep,
      log,
    });
    const files = list(values.files);
    const saved = addEntry(ctx, { kind: "regression", claim, ...result, ...measured(result), files: files.length ? files : tests }, values);
    out(values.json ? saved : `${saved.status}: ${saved.reason}`, values.json);
    saveRunResults(ctx, results, { scope: "some", error: resultsError });
  },

  async run(argv) {
    const dash = argv.indexOf("--");
    const own = dash === -1 ? argv : argv.slice(0, dash);
    const rest = dash === -1 ? [] : argv.slice(dash + 1);
    const { values } = parse(own, {
      kind: { type: "string" },
      cmd: { type: "string" },
      "expect-exit": { type: "string" },
      "expect-output": { type: "string" },
      "max-lines": { type: "string" },
      timeout: { type: "string" },
      scope: { type: "string" },
    });
    const ctx = context(values);
    const claim = requireClaim(values);
    const kind = values.kind ?? "cli";
    if (!["cli", "api", "migration", "build", "test"].includes(kind)) throw new Error("--kind must be cli, api, migration, build or test.");
    // One argument after -- is taken as a full shell command line; several are
    // quoted individually so the command runs exactly as typed.
    const command = values.cmd ?? (rest.length === 1 ? rest[0] : rest.map(shellQuote).join(" "));
    if (!command) throw new Error("Give the command after --, e.g. evidence-kit run --kind cli --claim \"…\" -- mytool export --csv");
    const scope = parseScope(values.scope);
    const readRun = kind === "test" && ctx.config.test_results ? watchResults(ctx.root, ctx.config.test_results) : null;
    const result = captureTranscript({
      command,
      cwd: ctx.root,
      maxLines: Number(values["max-lines"] ?? ctx.config.transcript.max_lines),
      expectExit: values["expect-exit"] === "any" ? null : Number(values["expect-exit"] ?? 0),
      expectOutput: values["expect-output"] ?? null,
      timeoutMs: values.timeout ? Number(values.timeout) * 1000 : 10 * 60_000,
    });
    const saved = addEntry(ctx, { kind, claim, ...result, ...measured(result) }, values);
    out(values.json ? saved : `${saved.status}: ${saved.reason}`, values.json);
    if (!readRun) return;
    let head;
    let error;
    try {
      head = readRun(result.data.exit);
    } catch (err) {
      error = err;
    }
    saveRunResults(ctx, { head }, { scope, error });
  },

  async results(argv) {
    const { values } = parse(argv, {
      file: { type: "string" },
      "base-file": { type: "string" },
      commit: { type: "string" },
      "base-commit": { type: "string" },
      scope: { type: "string" },
      test: { type: "string", multiple: true },
      "fails-on-base": { type: "boolean" },
    });
    if (!values.file && !values["base-file"] && !values.test) throw new Error("Pass --file with a Playwright JSON or JUnit XML file, or --claim and --test for a claim from the stored results.");
    if (values.claim && !values.test) throw new Error("Name the tests that show the claim with --test.");
    if (values.test) requireClaim(values);
    const ctx = context(values);
    const scope = parseScope(values.scope);
    const commitOf = (ref, fallback) => (ref ? git(["rev-parse", "--verify", `${ref}^{commit}`], ctx.root) : fallback);
    const commits = { head: commitOf(values.commit, headSha(ctx.root)), base: commitOf(values["base-commit"], ctx.baseSha) };
    // The same labels as for a run, so that tests have the same names on both sides.
    const paths = { ...dirLabels(path.join(ctx.root, ".evidence", "worktrees", `base-${commits.base.slice(0, 7)}`)), ...dirLabels(ctx.root) };
    const side = (file, commit) => file && resultsSide(readResults(file, { paths }), { commit, scope, origin: "import" });
    let results = loadManifest(ctx.root)?.results ?? {};
    if (values.file || values["base-file"]) {
      const sides = { head: side(values.file, commits.head), base: side(values["base-file"], commits.base) };
      results = saveResults(ctx, sides);
      if (values.file && !values.commit && fs.statSync(values.file).mtimeMs / 1000 < Number(git(["log", "-1", "--format=%ct"], ctx.root)))
        log("warning: the results file is older than the current commit. If the tests ran on another commit, name it with --commit.");
    }
    if (!values.test) return out(values.json ? results : Object.entries(results).map(([name, s]) => `${name} ${s.commit.slice(0, 7)}: ${countTests(s)}`).join("\n"), values.json);
    const { head } = results;
    if (!head) throw new Error("There are no test results for this branch. Pass them with --file.");
    const names = [...new Set(values.test.map((t) => findTest(head.tests, t)))];
    const result = claimFromTests(results, names, { failsOnBase: values["fails-on-base"] });
    const saved = addEntry(ctx, { kind: "test", claim: values.claim, source: "run", ...result }, values);
    out(values.json ? saved : `${saved.status}: ${saved.reason}`, values.json);
  },

  async media(argv) {
    const { values } = parse(argv, {
      kind: { type: "string" },
      file: { type: "string", multiple: true },
      screen: { type: "string" },
      width: { type: "string" },
      role: { type: "string" },
      status: { type: "string" },
      reason: { type: "string" },
    });
    const ctx = context(values);
    const claim = requireClaim(values);
    const kind = values.kind ?? (values.file?.every(isVideo) ? "video" : "screenshots");
    if (!values.file?.length) throw new Error("Pass at least one --file.");
    const dir = path.join(branchDir(ctx.root), "media");
    const media = values.file.map((f) => {
      if (!fs.existsSync(f)) throw new Error(`No such file: ${f}`);
      if (isVideo(f)) {
        const fitted = fitVideo(f, dir, { maxMB: ctx.config.media.max_mb, width: ctx.config.media.width, fps: ctx.config.media.fps });
        return { path: fitted.path };
      }
      return { path: stashMedia(ctx.root, f), screen: values.screen, width: values.width ? Number(values.width) : undefined, role: values.role };
    });
    const saved = addEntry(
      ctx,
      { kind, claim, media, source: "agent", status: values.status ?? "NOT-EVIDENCED", reason: values.reason ?? "recorded; not reviewed yet" },
      values,
    );
    out(values.json ? saved : `${saved.status}: ${saved.id}`, values.json);
  },

  async ui(argv) {
    const [sub, ...rest] = argv;
    const ui = await import("../lib/ui.mjs");
    if (sub === "install") {
      const { values } = parse(rest, { "with-deps": { type: "boolean" }, version: { type: "string" } });
      const root = repoRoot();
      const res = ui.installPlaywright(root, { withDeps: values["with-deps"], version: values.version ?? null, log });
      return out(
        res.mode === "repo"
          ? `Chromium installed for the repo's ${res.pkg} ${res.version}`
          : `Playwright ${res.version} and Chromium installed in ${res.dir}`,
      );
    }
    if (sub === "record") {
      const { values } = parse(rest, {
        flow: { type: "string" },
        url: { type: "string" },
        name: { type: "string" },
        viewport: { type: "string" },
        "storage-state": { type: "string" },
        accent: { type: "string" },
        "color-scheme": { type: "string" },
        "keep-raw": { type: "boolean" },
      });
      const ctx = context(values);
      const claim = requireClaim(values);
      if (!values.flow) throw new Error("--flow is required (a module exporting async (page, h) => {...}). See templates/ui-flow.mjs.");
      const url = values.url ?? (ctx.config.app.url ? ctx.config.app.url.replace("$PORT", String(ctx.config.app.port)) : null);
      const name = values.name ?? "demo";
      const result = await ui.recordFlow({
        root: ctx.root,
        flowPath: values.flow,
        url,
        name,
        viewport: ui.parseViewport(values.viewport ?? "1440x900"),
        storageState: values["storage-state"] ?? null,
        colorScheme: values["color-scheme"] ?? "light",
        accent: values.accent ?? "#4a8fff",
        renderWidth: ctx.config.media.width,
        fps: ctx.config.media.fps,
        maxMB: ctx.config.media.max_mb,
        keepRaw: values["keep-raw"],
        log,
      });
      const saved = addEntry(
        ctx,
        {
          kind: "video",
          claim,
          source: "agent",
          status: "NOT-EVIDENCED",
          reason: "Recorded. Nobody has reviewed the video yet.",
          media: [{ path: result.video }],
          rerun: values.rerun ?? `evidence-kit ui record --flow ${path.relative(ctx.root, path.resolve(values.flow))} --url ${url ?? "<url>"} --claim "…"`,
          data: { flow: path.relative(ctx.root, path.resolve(values.flow)), url, duration_ms: result.durationMs, bytes: result.bytes, screenplay: result.screenplay },
        },
        values,
      );
      const report = { id: saved.id, video: result.video, mb: +(result.bytes / 1048576).toFixed(2), duration_s: +(result.durationMs / 1000).toFixed(1), previews: result.previews, screenplay: result.screenplay };
      return out(
        values.json
          ? report
          : [
              `Recorded ${report.duration_s}s, ${report.mb} MB → ${report.video}`,
              "Look at each preview frame before marking it PROVEN:",
              ...report.previews.map((p) => `  ${p}`),
              `Then: evidence-kit set ${saved.id} --status PROVEN --reason "<what the frames show>"`,
              `To fine-tune (zoom, trims, speedups), edit ${report.screenplay} and re-render with open-capture.`,
            ].join("\n"),
        values.json,
      );
    }
    if (sub === "shots") {
      const { values } = parse(rest, {
        url: { type: "string" },
        widths: { type: "string" },
        height: { type: "string" },
        name: { type: "string" },
        role: { type: "string" },
        flow: { type: "string" },
        "full-page": { type: "boolean" },
        "storage-state": { type: "string" },
      });
      const ctx = context(values);
      const claim = requireClaim(values);
      if (!values.url) throw new Error("--url is required.");
      if (values.role && !["before", "after"].includes(values.role)) throw new Error("--role must be before or after.");
      const widths = list(values.widths ?? "1440").map(Number);
      const shots = await ui.screenshots({
        root: ctx.root,
        url: values.url,
        widths,
        height: Number(values.height ?? 900),
        flowPath: values.flow ?? null,
        name: values.name ?? "Screen",
        role: values.role ?? null,
        fullPage: values["full-page"],
        storageState: values["storage-state"] ?? null,
      });
      // Merge into an existing screenshots entry with the same id, so a
      // "before" run and an "after" run end up in one table.
      const id = values.id ?? `screenshots-${(values.name ?? "screen").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      const existing = loadManifest(ctx.root)?.entries.find((e) => e.id === id);
      const key = (m) => `${m.screen}|${m.role ?? ""}|${m.width}`;
      const merged = [...(existing?.media ?? []).filter((m) => !shots.some((s) => key(s) === key(m))), ...shots];
      const saved = addEntry(
        ctx,
        { id, kind: "screenshots", claim, source: "agent", status: existing?.status === "PROVEN" ? "NOT-EVIDENCED" : existing?.status ?? "NOT-EVIDENCED", reason: "Captured. Nobody has reviewed the screenshots yet.", media: merged },
        { ...values, id },
      );
      return out(values.json ? { id: saved.id, files: shots.map((s) => s.path) } : [`Saved ${shots.length} screenshot(s) to entry ${saved.id}:`, ...shots.map((s) => `  ${s.path}`), `Look at them, then: evidence-kit set ${saved.id} --status PROVEN --reason "…"`].join("\n"), values.json);
    }
    throw new Error("Usage: evidence-kit ui install|record|shots …");
  },

  async none(argv) {
    const { values } = parse(argv, { reason: { type: "string" } });
    const ctx = context(values);
    if (!values.reason) throw new Error("--reason is required, e.g. --reason \"Only README wording changed\".");
    const saved = addEntry(ctx, { id: "none", kind: "none", claim: "No evidence needed", source: "agent", status: "SKIPPED", reason: values.reason }, values);
    out(values.json ? saved : `Recorded: no evidence needed (${values.reason}).`, values.json);
  },

  async set(argv) {
    // Give --reason more than once for numbered steps ("What it shows: 1. … 2. …").
    const { values, positionals } = parse(argv, { status: { type: "string" }, reason: { type: "string", multiple: true } });
    const root = repoRoot();
    const [id] = positionals;
    const manifest = loadManifest(root);
    const entry = manifest?.entries.find((e) => e.id === id);
    if (!manifest || !entry) throw new Error(`No entry "${id}". Run evidence-kit status.`);
    if (values.status && !STATUSES.includes(values.status)) throw new Error(`Bad status ${values.status}`);
    if (values.status && entry.source === "run") {
      const allowed = SET_AFTER_RUN[entry.run_status] ?? [];
      if (!allowed.includes(values.status))
        throw new Error(`The run gave ${entry.run_status} for "${id}", so set can choose only ${allowed.join(", ")}. To get another result, run the check again.`);
    }
    if (values.status) entry.status = values.status;
    if (values.reason?.length) entry.reason = values.reason.join("\n");
    if (values.notes) entry.notes = values.notes;
    if (values.claim) {
      if (entry.source === "run") entry.original_claim ??= entry.claim;
      entry.claim = values.claim;
    }
    manifest.updated_at = new Date().toISOString();
    saveManifest(root, manifest);
    warnProse([entry]);
    out(values.json ? entry : `[${entry.id}] ${entry.status}: ${entry.reason}`, values.json);
  },

  async remove(argv) {
    const { positionals } = parse(argv, {});
    const root = repoRoot();
    out(removeEntry(root, positionals[0]) ? `Removed ${positionals[0]}.` : `No entry ${positionals[0]}.`);
  },

  async worktree(argv) {
    const { values, positionals } = parse(argv, { setup: { type: "string" }, remove: { type: "boolean" } });
    const ctx = context(values);
    const which_ = positionals[0] ?? "base";
    const sha = which_ === "base" ? ctx.baseSha : headSha(ctx.root);
    const dir = ensureWorktree(sha, ctx.root, which_);
    if (values.remove) {
      removeWorktree(dir, ctx.root);
      return out(`Removed ${dir}`);
    }
    const setup = values.setup ?? ctx.config.setup;
    if (setup) {
      log(`setup in ${dir}: ${setup}`);
      const r = runShell(setup, { cwd: dir, timeoutMs: 30 * 60_000 });
      if (r.code !== 0) throw new Error(`Setup failed (exit ${r.code}).`);
    }
    out(dir);
  },

  async clean(argv) {
    parse(argv, {});
    const root = repoRoot();
    const wt = path.join(root, ".evidence", "worktrees");
    if (fs.existsSync(wt)) for (const d of fs.readdirSync(wt)) removeWorktree(path.join(wt, d), root);
    fs.rmSync(branchDir(root), { recursive: true, force: true });
    out("Cleaned worktrees and this branch's evidence.");
  },

  async render(argv) {
    const { values } = parse(argv, { out: { type: "string" }, html: { type: "string" } });
    const root = repoRoot();
    const manifest = loadManifest(root);
    if (!manifest) throw new Error("No evidence recorded for this branch yet.");
    warnProse(manifest.entries);
    if (values.html) {
      const { html, embedded } = renderHtml(manifest, { root, currentHead: headSha(root) });
      fs.writeFileSync(values.html, html);
      out(`Wrote ${values.html} (${(Buffer.byteLength(html) / 1048576).toFixed(1)} MB, ${embedded} media file(s) embedded).`);
      if (!values.out) return;
    }
    const { markdown, attachments } = renderManifest(manifest, { root, currentHead: headSha(root) });
    if (values.out) {
      fs.writeFileSync(values.out, markdown);
      return out(`Wrote ${values.out} (${attachments.length} media file(s) referenced).`);
    }
    out(markdown);
  },

  async post(argv) {
    const { values } = parse(argv, { pr: { type: "string" }, target: { type: "string" }, "dry-run": { type: "boolean" } });
    if (values.target && !["artifact", "comment", "body"].includes(values.target)) throw new Error(`--target must be artifact, comment or body, not "${values.target}".`);
    const root = repoRoot();
    const config = loadConfig(root);
    const manifest = loadManifest(root);
    if (!manifest?.entries.length) throw new Error("No evidence recorded for this branch. Record some, or run `evidence-kit none --reason …`.");
    const head = headSha(root);
    if (manifest.head !== head) {
      log(`warning: evidence was last updated at ${manifest.head.slice(0, 7)}, HEAD is ${head.slice(0, 7)}; entries from older commits are marked in the evidence`);
    }
    manifest.head = head;
    const pending = manifest.entries.filter((e) => ["video", "screenshots"].includes(e.kind) && e.status === "NOT-EVIDENCED" && /not reviewed|review the|Nobody has reviewed/.test(e.reason ?? ""));
    warnProse(manifest.entries);
    if (pending.length) log(`warning: ${pending.length} media entr${pending.length === 1 ? "y has" : "ies have"} not been reviewed (${pending.map((e) => e.id).join(", ")})`);
    const report = postEvidence({
      root,
      manifest,
      pr: values.pr ? Number(values.pr) : null,
      target: values.target ?? config.post.target,
      artifactName: config.post.artifact_name,
      gate: baseGateConfig(root, config),
      dryRun: values["dry-run"],
      maxTranscriptLines: config.transcript.max_lines,
      log,
    });
    for (const w of report.warnings ?? []) log(`warning: ${w}`);
    if (report.attach_skipped) log(`warning: media not attached: ${report.attach_skipped}`);
    if (report.unresolved?.length) log(`warning: some media references did not resolve: ${report.unresolved.join(", ")}`);
    if (values["dry-run"]) return out(values.json ? report : report.markdown, values.json);
    const where = { artifact: `as the "${config.post.artifact_name}" artifact`, comment: "as a comment", body: "in the description" }[report.where] ?? "";
    out(values.json ? report : `Posted evidence to PR #${report.pr} ${where}${report.url ? `: ${report.url}` : ""}`.replace(/ {2,}/g, " "), values.json);
    if (report.gate && !values.json) out(`Evidence status: ${report.gate.state}. ${report.gate.reason}`);
  },

  async check(argv) {
    const { values } = parse(argv, { pr: { type: "string" }, repo: { type: "string" }, "set-status": { type: "boolean" } });
    let root = /** @type {string | null} */ (null);
    try {
      root = repoRoot();
    } catch {
      // the gate can run without a checkout when --repo and --pr are given
    }
    const config = root ? loadConfig(root) : loadConfig(process.cwd());
    let pr = values.pr ? Number(values.pr) : null;
    const slug = values.repo ?? process.env.GITHUB_REPOSITORY ?? (root ? originSlug(root) : null);
    if (!pr && process.env.GITHUB_EVENT_PATH && fs.existsSync(process.env.GITHUB_EVENT_PATH)) {
      const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
      pr = event.pull_request?.number ?? (event.issue?.pull_request ? event.issue.number : null) ?? (event.inputs?.pr ? Number(event.inputs.pr) : null);
    }
    if (!pr || !slug) throw new Error("Pass --pr and --repo (or run inside GitHub Actions on a pull_request or issue_comment event).");
    const result = checkPr({ slug, pr, gate: config.gate, setStatus: values["set-status"], cwd: root ?? process.cwd() });
    if (values.json) out(result, true);
    else out(`${{ success: "PASS", pending: "PENDING", failure: "FAIL" }[result.state]}: ${result.reason}${result.url ? ` (${result.url})` : ""}`);
    // With --set-status the commit status carries the result, so the job itself only
    // fails when the status could not be written. Otherwise the first run on a
    // new PR (before evidence is posted) would leave a red job that the later
    // issue_comment run, which is not attached to the PR, can never clear.
    if (values["set-status"]) {
      if (result.status_error) {
        log(`error: could not set commit status: ${result.status_error}`);
        process.exitCode = 1;
      }
    } else if (!result.ok) process.exitCode = 1;
  },

  async init(argv) {
    const { values } = parse(argv, { ci: { type: "boolean" }, "with-agent": { type: "boolean" }, agent: { type: "string" }, force: { type: "boolean" } });
    const agent = values.agent ?? "claude";
    const AGENTS = { claude: { template: "evidence-agent.yml", secret: "CLAUDE_CODE_OAUTH_TOKEN (a Claude subscription) or ANTHROPIC_API_KEY (API billing)" }, codex: { template: "evidence-agent-codex.yml", secret: "OPENAI_API_KEY" } };
    if (!AGENTS[agent]) throw new Error(`--agent must be claude or codex, not "${agent}".`);
    const root = repoRoot();
    const done = [];
    const cfg = path.join(root, CONFIG_FILE);
    if (!fs.existsSync(cfg) || values.force) {
      fs.copyFileSync(path.join(KIT_ROOT, "templates", "evidence.json"), cfg);
      done.push(`wrote ${CONFIG_FILE} (edit base, setup, test, app and benchmarks)`);
    }
    const gi = path.join(root, ".gitignore");
    const current = fs.existsSync(gi) ? fs.readFileSync(gi, "utf8") : "";
    if (!/^\/?\.evidence\/?$/m.test(current)) {
      fs.appendFileSync(gi, `${current && !current.endsWith("\n") ? "\n" : ""}.evidence/\n`);
      done.push("added .evidence/ to .gitignore");
    }
    done.push(...initClaudeSettings(root, values.force));
    done.push(...initAgentsMd(root, values.force));
    const workflows = []; // [template, installed name]
    if (values.ci) workflows.push(["evidence-gate.yml", "evidence-gate.yml"]);
    if (values["with-agent"]) workflows.push([AGENTS[agent].template, "evidence-agent.yml"]);
    for (const [template, name] of workflows) {
      const rel = path.join(".github", "workflows", name);
      const dest = path.join(root, rel);
      if (!fs.existsSync(dest) || values.force) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(KIT_ROOT, "templates", "workflows", template), dest);
        done.push(`wrote ${rel}`);
      }
    }
    if (values["with-agent"]) done.push(`evidence-agent.yml needs the EVIDENCE_GH_TOKEN secret, plus ${AGENTS[agent].secret}; see its header`);
    if (!fs.existsSync(path.join(root, "CLAUDE.md"))) done.push("Claude Code reads CLAUDE.md, not AGENTS.md: if you add a CLAUDE.md, put `@AGENTS.md` in it");
    out(done.map((d) => `- ${d}`).join("\n"));
  },
};

const MARKETPLACE = { name: "evidence-kit", repo: "redhaven-oss/evidence-kit" };
const PLUGIN_ID = "evidence-kit@evidence-kit";
const RULE_START = "<!-- evidence-kit:rule:start -->";
const RULE_END = "<!-- evidence-kit:rule:end -->";

/** Enable the plugin for everyone who opens the repo in Claude Code, merging into existing settings. */
function initClaudeSettings(root, force) {
  const rel = path.join(".claude", "settings.json");
  const file = path.join(root, rel);
  let settings = {};
  if (fs.existsSync(file)) {
    try {
      settings = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      return [`left ${rel} alone: it is not valid JSON (${err.message}); add extraKnownMarketplaces and enabledPlugins by hand`];
    }
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
      return [`left ${rel} alone: it is not a JSON object`];
    }
  }
  const before = JSON.stringify(settings);
  settings.extraKnownMarketplaces ??= {};
  const markets = settings.extraKnownMarketplaces;
  if (!markets[MARKETPLACE.name] || force) markets[MARKETPLACE.name] = { source: { source: "github", repo: MARKETPLACE.repo } };
  settings.enabledPlugins ??= {};
  const enabled = settings.enabledPlugins;
  // An explicit false is someone's decision; only --force overrides it.
  if (enabled[PLUGIN_ID] === undefined || force) enabled[PLUGIN_ID] = true;
  if (JSON.stringify(settings) === before) {
    return enabled[PLUGIN_ID] === false ? [`${rel} disables ${PLUGIN_ID}; left as is (use --force to enable it)`] : [];
  }
  const existed = fs.existsSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return [`${existed ? "updated" : "wrote"} ${rel} (enables the ${PLUGIN_ID} plugin from ${MARKETPLACE.repo})`];
}

/** Add the evidence rule to AGENTS.md so agents other than Claude Code follow it too. */
function initAgentsMd(root, force) {
  const file = path.join(root, "AGENTS.md");
  const rule = fs.readFileSync(path.join(KIT_ROOT, "templates", "CLAUDE.md.snippet"), "utf8").trim();
  const section = `${RULE_START}\n${rule}\n${RULE_END}`;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `# AGENTS.md\n\n${section}\n`);
    return ["wrote AGENTS.md with the pull request evidence rule"];
  }
  const text = fs.readFileSync(file, "utf8");
  const s = text.indexOf(RULE_START);
  const e = text.indexOf(RULE_END);
  if (s !== -1 && e > s) {
    if (!force) return [];
    const next = text.slice(0, s) + section + text.slice(e + RULE_END.length);
    if (next === text) return [];
    fs.writeFileSync(file, next);
    return ["replaced the evidence rule in AGENTS.md"];
  }
  fs.writeFileSync(file, `${text.replace(/\s*$/, "")}\n\n${section}\n`);
  return ["added the pull request evidence rule to AGENTS.md"];
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return out(HELP);
  if (cmd === "--version") return out(JSON.parse(fs.readFileSync(path.join(KIT_ROOT, "package.json"), "utf8")).version);
  const fn = commands[cmd];
  if (!fn) throw new Error(`Unknown command "${cmd}". Run evidence-kit --help.`);
  if (argv.includes("--help") || argv.includes("-h")) return out(HELP);
  if (cmd === "doctor" && argv.includes("--fetch")) {
    ensureOpenCapture({ log });
    argv.splice(argv.indexOf("--fetch"), 1);
  }
  await fn(argv);
}

main().catch((err) => {
  process.stderr.write(`evidence-kit: ${err.message}\n`);
  process.exitCode = 1;
});
