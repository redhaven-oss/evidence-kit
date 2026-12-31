// Test results for the whole branch: read a Playwright JSON or JUnit XML file, keep it in the
// manifest, and give claims a status from named tests in it. See skills/prove-pr/references/results.md.
import fs from "node:fs";
import path from "node:path";
import { mask } from "./mask.mjs";
import { cleanTerminal, truncateLines } from "./transcript.mjs";

const SEP = " › ";
// Playwright's own outcome of a test after its retries, so `test.fail()` counts as passed when it fails.
const PLAYWRIGHT = { expected: "passed", unexpected: "failed", flaky: "flaky", skipped: "skipped" };

/** Playwright JSON (`JSONReport` in playwright/types/testReporter). */
function parsePlaywright(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    throw new Error("it is cut off, or it is not valid JSON");
  }
  if (!Array.isArray(report?.suites) || !report.stats) throw new Error("it is JSON, but not a Playwright JSON report");
  const reporters = Array.isArray(report.config?.reporter) ? report.config.reporter : [];
  if (reporters.some((r) => r?.[0] === "json" && r[1]?.onlyFailures))
    throw new Error('Playwright wrote it with "onlyFailures", so the tests that passed are not in it. Turn that option off');
  const tests = [];
  const walk = (suite, titles) => {
    const here = [...titles, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const status = PLAYWRIGHT[t.status];
        if (!status) throw new Error(`it has a test with the unknown status "${t.status}"`);
        const errors = (t.results ?? []).flatMap((r) => r.errors ?? []);
        tests.push({ name: [t.projectName, ...here, spec.title].filter(Boolean).join(SEP), status, message: errors.at(-1)?.message ?? errors.at(-1)?.value });
      }
    }
    for (const s of suite.suites ?? []) walk(s, here);
  };
  for (const s of report.suites) walk(s, []);
  return { tests, errors: (report.errors ?? []).map((e) => e.message ?? e.value ?? "Unknown error"), partial: Boolean(report.config?.shard) };
}

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? all;
    const n = Number.parseInt(hex ?? dec, hex ? 16 : 10);
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });

/** @typedef {{ name: string, attrs: Record<string, string>, children: XmlNode[], text: string }} XmlNode */

/** The element tree of an XML document. Throws when it is cut off. No DTDs or external entities. */
function parseXml(text) {
  /** @type {XmlNode} */
  const root = { name: "", attrs: {}, children: [], text: "" };
  const stack = [root];
  const open = () => stack[stack.length - 1];
  const tag = /<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
  const cutOff = () => new Error("it is cut off, or it is not valid XML");
  const past = (end, from) => {
    const i = text.indexOf(end, from);
    if (i === -1) throw cutOff();
    return i + end.length;
  };
  let pos = 0;
  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    open().text += decode(text.slice(pos, lt === -1 ? undefined : lt));
    if (lt === -1) break;
    if (text.startsWith("<!--", lt)) pos = past("-->", lt);
    else if (text.startsWith("<![CDATA[", lt)) {
      pos = past("]]>", lt);
      open().text += text.slice(lt + 9, pos - 3);
    } else if (text.startsWith("<?", lt)) pos = past("?>", lt);
    else if (text.startsWith("<!", lt)) pos = past(">", lt);
    else {
      tag.lastIndex = lt;
      const m = tag.exec(text);
      if (!m) throw cutOff();
      const [all, close, name, attrs, selfClose] = m;
      pos = lt + all.length;
      if (close) {
        if (stack.length === 1 || stack.pop()?.name !== name) throw cutOff();
        continue;
      }
      /** @type {XmlNode} */
      const node = { name, attrs: {}, children: [], text: "" };
      for (const [, key, dq, sq] of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[key] = decode(dq ?? sq);
      open().children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) throw cutOff();
  return root.children[0];
}

const squash = (s) => s.replace(/\s+/g, ""); // an attribute loses its line breaks

/** JUnit XML, as Surefire, pytest, Playwright, Vitest, jest-junit and Node write it. */
function parseJunit(text) {
  const root = parseXml(text);
  if (!["testsuites", "testsuite"].includes(root.name)) throw new Error("it is XML, but not a JUnit report");
  const tests = [];
  let todoFailures = 0;
  const walk = (node, titles, pytest) => {
    for (const c of node.children) {
      if (c.name === "testsuite") walk(c, [...titles, c.attrs.name], pytest || c.attrs.name === "pytest");
      if (c.name !== "testcase") continue;
      const has = (...names) => c.children.find((x) => names.includes(x.name));
      const skip = has("skipped");
      const bad = has("failure", "error");
      const retried = has("flakyFailure", "flakyError");
      const said = `${c.attrs.status ?? ""} ${c.attrs.result ?? ""}`; // CTest and GoogleTest
      // Node marks a failing `todo` test as both skipped and failed, and does not fail the run for it.
      const todo = Boolean(bad && skip?.attrs.type === "todo");
      if (todo) todoFailures++;
      let status = "passed";
      if (todo) status = "skipped";
      else if (bad || /\b(fail|failed|error)\b/i.test(said)) status = "failed";
      else if (skip || /\b(notrun|disabled|skipped|suppressed)\b/i.test(said)) status = "skipped";
      else if (retried) status = "flaky";
      const { classname, name = "" } = c.attrs;
      // Node writes the class name "test" for every test; its suites tell the tests apart.
      const parts = classname === name ? [name] : classname && classname !== "test" ? [classname, name] : [...titles, name];
      const why = bad ?? retried;
      const detail = why?.text.trim() || why?.children.find((x) => x.name === "stackTrace")?.text.trim() || "";
      const summary = why?.attrs.message ?? "";
      tests.push({ name: parts.filter(Boolean).join(SEP), status, message: squash(detail).includes(squash(summary)) ? detail : `${summary}\n${detail}`, pytest });
    }
  };
  walk(root.name === "testsuites" ? root : { children: [root] }, [], root.attrs.name === "pytest tests");

  // A test file that did not load can be missing from the tests but still be in the counts.
  const count = (n) => (Number(n.attrs.failures) || 0) + (Number(n.attrs.errors) || 0);
  const suites = root.children.filter((c) => c.name === "testsuite");
  const declared = Math.max(count(root), suites.reduce((sum, s) => sum + count(s), 0));
  const errors = [];
  if (declared > todoFailures && !tests.some((t) => t.status === "failed")) errors.push(`The file counts ${declared} failures, but no test in it has one.`);
  return { tests: pytestRetries(tests), errors, partial: false };
}

/**
 * pytest-rerunfailures writes each attempt as a testcase of its own, and a failed attempt that was
 * run again has no <failure>. pytest names are unique, so a second testcase is a second attempt.
 */
function pytestRetries(tests) {
  const byName = new Map();
  const out = [];
  for (const { pytest, ...t } of tests) {
    const first = pytest && byName.get(t.name);
    if (!first) {
      out.push(t);
      if (pytest) byName.set(t.name, t);
    } else if (first.status !== "failed") {
      Object.assign(first, t.status === "passed" ? { status: "flaky" } : t);
    }
  }
  return out;
}

/** One line without control characters, with secrets masked. The same for names in a file and names that the agent gives. */
const tidyName = (s, paths) => mask(cleanTerminal(String(s)), { paths }).text.replace(/[\s\p{Cc}]+/gu, " ").trim();
const tidyMessage = (s, paths) => truncateLines(mask(cleanTerminal(String(s)), { paths }).text.trim(), 15).text.slice(0, 1500);

/**
 * Read a results file. Returns { format, tests: [{ name, status, message? }], errors, partial }.
 * status is passed, failed, flaky (passed on retry) or skipped. `errors` are problems outside the
 * tests, such as a test file that did not load. Throws when the file cannot be read as a whole.
 */
export function readResults(file, { paths = {} } = {}) {
  let parsed;
  let format;
  try {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
    if (!text) throw new Error("it is empty");
    if (!/^[<{]/.test(text)) throw new Error("it is not Playwright JSON or JUnit XML");
    format = text[0] === "<" ? "junit" : "playwright";
    parsed = format === "junit" ? parseJunit(text) : parsePlaywright(text);
  } catch (err) {
    throw new Error(`Cannot use the results file ${file}: ${err.code === "ENOENT" ? "there is no such file" : err.message}.`);
  }
  const tests = parsed.tests.map((t) => ({
    name: tidyName(t.name, paths) || "(no name)",
    status: t.status,
    ...(["failed", "flaky"].includes(t.status) && t.message?.trim() ? { message: tidyMessage(t.message, paths) } : {}),
  }));
  // Two tests with one name: number them all, so that a name never means the wrong test.
  const total = {};
  const seen = {};
  for (const t of tests) total[`$${t.name}`] = (total[`$${t.name}`] ?? 0) + 1;
  for (const t of tests) {
    const key = `$${t.name}`;
    if (total[key] === 1) continue;
    seen[key] = (seen[key] ?? 0) + 1;
    t.name = `${t.name} (${seen[key]})`;
  }
  return { format, tests, errors: parsed.errors.map((e) => tidyMessage(e, paths)), partial: parsed.partial };
}

/** Labels for the directory that the tests ran in, so that names are the same on both sides. */
export function dirLabels(dir) {
  const labels = { [dir]: "." };
  if (fs.existsSync(dir)) labels[fs.realpathSync(dir)] = ".";
  return labels;
}

/**
 * Watch the results file around one test run in `dir`. Call the returned function with the exit
 * code after the run: it reads the file, or returns null when that run did not write it.
 */
export function watchResults(dir, file) {
  const full = path.resolve(dir, file);
  const stat = () => fs.statSync(full, { bigint: true, throwIfNoEntry: false });
  const stamp = (s) => s && `${s.ino} ${s.size} ${s.mtimeNs}`;
  const before = stamp(stat());
  const started = Date.now();
  return (exit) => {
    const now = stat();
    // An older file can also be copied into place with its old time. Some file systems round to 2 s.
    if (!now || stamp(now) === before || Number(now.mtimeMs) < started - 2000) return null;
    const results = readResults(full, { paths: dirLabels(dir) });
    if (exit !== 0 && !results.errors.length && !results.tests.some((t) => t.status === "failed"))
      results.errors.push("The test command failed, but the results show no failed test.");
    return results;
  };
}

/** One side of `manifest.results`. scope is "all", "some", or null when nobody said. */
export function resultsSide(read, { commit, scope = /** @type {string | null} */ (null), origin }) {
  const { partial, ...results } = read;
  return { commit, scope: partial ? "some" : scope, origin, ...results };
}

function mergeSides(old, side) {
  return {
    ...side,
    scope: old.scope === "all" ? "all" : old.scope === side.scope ? side.scope : null,
    origin: old.origin === side.origin ? side.origin : "mixed",
    format: old.format === "junit" ? "junit" : side.format,
    tests: [...new Map([...old.tests, ...side.tests].map((t) => [t.name, t])).values()],
    errors: [...new Set([...old.errors, ...side.errors])],
  };
}

/**
 * Put new results into the manifest and update the claims that use them. With `merge`, results
 * for a commit that already has some are added to them, so that a run of a few tests does not
 * hide what the other tests did. Returns the updated entries.
 */
export function storeResults(manifest, sides, { merge = false } = {}) {
  const results = { ...manifest.results };
  for (const name of ["base", "head"]) {
    const side = sides[name];
    if (!side) continue;
    const old = results[name];
    results[name] = merge && side.scope !== "all" && old?.commit === side.commit ? mergeSides(old, side) : side;
  }
  if (!results.head) throw new Error("There are no test results for this branch. Pass them with --file.");
  manifest.results = results;
  const linked = manifest.entries.filter((e) => e.data?.tests);
  for (const e of linked) Object.assign(e, claimFromTests(results, e.data.tests, { failsOnBase: e.data.fails_on_base }));
  return linked;
}

const lastPart = (name) => name.split(/ › | > /).at(-1);

function similarity(a, b) {
  const pairs = (s) => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2).toLowerCase()));
  const [x, y] = [pairs(a), pairs(b)];
  return (2 * [...x].filter((p) => y.has(p)).length) / (x.size + y.size || 1);
}

/** The full name of the one test that `query` names: its full name, or the end of it. Throws otherwise. */
export function findTest(tests, query) {
  const q = tidyName(query, {});
  const names = tests.map((t) => t.name);
  if (names.includes(q)) return q;
  const list = (found) => found.slice(0, 5).map((n) => `\n  ${n}`).join("") + (found.length > 5 ? `\n  … and ${found.length - 5} more` : "");
  const found = q ? names.filter((n) => n.endsWith(`${SEP}${q}`) || n.endsWith(` > ${q}`) || n.replace(/ \(\d+\)$/, "") === q) : [];
  if (found.length === 1) return found[0];
  if (found.length) throw new Error(`"${q}" is the name of ${found.length} tests. Give the full name of one:${list(found)}`);
  const close = names
    .map((n) => [n, n.toLowerCase().includes(q.toLowerCase()) ? 1 : Math.max(similarity(q, n), similarity(q, lastPart(n)))])
    .filter(([, score]) => score > 0.3)
    .sort((a, b) => b[1] - a[1])
    .map(([n]) => n);
  throw new Error(`No test named "${q}" is in the results for this branch.${close.length ? ` Close matches:${list(close)}` : ""}`);
}

/**
 * What the named tests say about a claim: the entry fields that depend on the results. With
 * `failsOnBase` (a bug fix), the tests must also fail on the base.
 */
export function claimFromTests(results, names, { failsOnBase = false } = {}) {
  const statusOn = (side, name) => results[side]?.tests.find((t) => t.name === name)?.status ?? null;
  const rows = names.map((name) => ({ name, base: statusOn("base", name), head: statusOn("head", name) }));
  const n = rows.length;
  const count = (side, ...statuses) => rows.filter((r) => statuses.includes(r[side])).length;
  const tests = (k) => (n === 1 ? "The named test" : `${k} of the ${n} named tests`);
  const verb = (k, one, many) => (k === 1 ? one : many);
  const problems = [];
  const add = (k, one, many) => k && problems.push(`${tests(k)} ${verb(k, one, many)}.`);
  const failed = count("head", "failed");
  let status = "PROVEN";
  if (failed) {
    status = "FAILED";
    add(failed, "fails on this pull request", "fail on this pull request");
  } else {
    add(count("head", "flaky"), "passed only on a retry", "passed only on a retry");
    add(count("head", "skipped"), "was skipped", "were skipped");
    add(count("head", null), "is not in the results for this pull request", "are not in the results for this pull request");
    if (failsOnBase && !results.base) problems.push("There are no test results for the base branch.");
    else if (failsOnBase) {
      const passes = count("base", "passed", "flaky");
      add(passes, "also passes on the base branch, so it does not show the bug", "also pass on the base branch, so they do not show the bug");
      add(count("base", "skipped", null), "did not run on the base branch", "did not run on the base branch");
    }
    if (problems.length) status = "NOT-EVIDENCED";
  }
  const all = n === 1 ? "The named test" : n === 2 ? "Both named tests" : `All ${n} named tests`;
  const good = failsOnBase
    ? `${all} ${verb(n, "fails", "fail")} on the base branch and ${verb(n, "passes", "pass")} on this pull request.`
    : `${all} ${verb(n, "passes", "pass")} on this pull request.`;
  return {
    status,
    run_status: status,
    reason: problems.join(" ") || good,
    head: results.head.commit,
    data: { tests: names, fails_on_base: failsOnBase, rows, commits: { base: results.base?.commit ?? null, head: results.head.commit } },
  };
}
