// Test results: reading real reports of several tools, the scoreboard, and claims from named tests.
// The files in fixtures/results come from real runs, with paths and host names replaced.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluate } from "../lib/gate.mjs";
import { cell, code, parseMarker, renderManifest } from "../lib/render.mjs";
import { claimFromTests, findTest, readResults, resultsSide, storeResults, watchResults } from "../lib/results.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "..", "bin", "evidence.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ek-results-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fixture = (name) => readResults(path.join(HERE, "fixtures", "results", name));
const from = (text, name = "r.txt") => {
  fs.writeFileSync(path.join(tmp, name), text);
  return readResults(path.join(tmp, name));
};
const counts = ({ tests }) => ["passed", "failed", "flaky", "skipped"].map((s) => tests.filter((t) => t.status === s).length);
const statusOf = ({ tests }, name) => tests.find((t) => t.name === name)?.status;

test("Playwright JSON: the final outcome of each test in each project", () => {
  const r = fixture("playwright.json");
  assert.deepEqual(counts(r), [4, 6, 2, 2]);
  const on = (name) => statusOf(r, `chromium › a.spec.js › cart › ${name}`);
  assert.equal(on("flaky one"), "flaky");
  assert.equal(on("times out"), "failed");
  assert.equal(on("known bug"), "passed", "test.fail() that fails is expected");
  assert.equal(on("fixed known bug"), "failed", "test.fail() that passes is not");
  assert.ok(on("fails token=[REDACTED]"), "names are masked");
});

test("JUnit XML of several tools", () => {
  const pw = fixture("playwright-junit.xml"); // written with includeRetries
  assert.deepEqual(counts(pw), [4, 6, 2, 2]);
  assert.equal(statusOf(pw, "a.spec.js › cart › flaky one (2)"), "flaky", "the project is not in the file, so equal names get a number");
  const vitest = fixture("vitest-junit.xml");
  assert.deepEqual(counts(vitest), [2, 2, 0, 2]);
  assert.match(vitest.tests.find((t) => t.name === "a.test.js › cart > fails").message, /expected 1 to be 2/);
  const node = fixture("node-junit.xml");
  assert.equal(statusOf(node, "cart › later"), "skipped", "a failing todo does not fail the run");
  assert.deepEqual(counts(node), [2, 2, 0, 2]);
  const wrapped = from('<testsuite><testcase name="x"><failure message="one two">Error: one\ntwo</failure></testcase></testsuite>');
  assert.equal(wrapped.tests[0].message, "Error: one\ntwo", "the message attribute is not repeated when only its line breaks differ");
  // pytest-rerunfailures repeats the testcase. A failed attempt that ran again looks like a pass.
  const pytest = fixture("pytest-reruns-junit.xml");
  assert.deepEqual(pytest.tests.map((t) => [t.name, t.status]), [
    ["test_s › test_flaky", "flaky"],
    ["test_s › test_sub", "failed"],
    ["test_s › test_subok", "passed"],
    ["test_s › test_td", "failed"],
  ]);
  const surefire = from(`<testsuite name="shop.CartTest" tests="3" errors="0" skipped="0" failures="1" flakes="1">
    <testcase name="retried" classname="shop.CartTest"><flakyError message="timeout" type="T"><stackTrace>T: timeout</stackTrace></flakyError></testcase>
    <testcase name="broken" classname="shop.CartTest"><failure message="no" type="A"/><rerunFailure message="no" type="A"/></testcase>
    <testcase name="off" classname="shop.CartTest" status="notrun"/></testsuite>`);
  assert.deepEqual(surefire.tests.map((t) => t.status), ["flaky", "failed", "skipped"]);
  assert.equal(surefire.tests[0].message, "T: timeout");
});

test("bad files are errors, and problems outside the tests are kept", () => {
  for (const name of ["playwright.json", "vitest-junit.xml"]) {
    const text = fs.readFileSync(path.join(HERE, "fixtures", "results", name), "utf8").trimEnd();
    for (const share of [0.3, 0.7, 0.98]) assert.throws(() => from(text.slice(0, Math.floor(text.length * share))), /cut off/, `${name} at ${share}`);
  }
  assert.throws(() => from(""), /it is empty/);
  assert.throws(() => from("1 passed"), /not Playwright JSON or JUnit XML/);
  assert.throws(() => from('{"numPassedTests":3}'), /not a Playwright JSON report/);
  assert.throws(() => from("<html><body></body></html>"), /not a JUnit report/);
  assert.throws(() => readResults(path.join(tmp, "missing.xml")), /there is no such file/);
  const stats = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  assert.throws(() => from(JSON.stringify({ config: { reporter: [["json", { onlyFailures: true }]] }, suites: [], errors: [], stats })), /onlyFailures/);
  assert.deepEqual(from(JSON.stringify({ suites: [], errors: [{ message: "Error: cannot load a.spec.js" }], stats })).errors, ["Error: cannot load a.spec.js"]);
  assert.match(from('<testsuites failures="1"><testsuite name="a" failures="1"><testcase name="x"/></testsuite></testsuites>').errors[0], /counts 1 failures, but no test/);
  // A shard is only a part of the tests, whatever the agent says.
  assert.equal(resultsSide(from(JSON.stringify({ config: { shard: { current: 1, total: 3 } }, suites: [], stats })), { commit: "a", scope: "all", origin: "import" }).scope, "some");
});

test("watchResults only takes a file that the run wrote", () => {
  const xml = '<testsuites><testsuite name="a"><testcase name="x" classname="a"/></testsuite></testsuites>';
  const file = path.join(tmp, "w.xml");
  const old = path.join(tmp, "old.xml");
  fs.writeFileSync(old, xml);
  fs.utimesSync(old, 1000, 1000);
  assert.equal(watchResults(tmp, "none.xml")(0), null, "never written");
  fs.writeFileSync(file, xml);
  assert.equal(watchResults(tmp, "w.xml")(0), null, "left from an earlier run");
  const copied = watchResults(tmp, "w.xml");
  fs.rmSync(file);
  execFileSync("cp", ["-p", old, file]);
  assert.equal(copied(0), null, "an old file put in its place");
  const written = watchResults(tmp, "w.xml");
  fs.writeFileSync(file, xml);
  assert.equal(written(0)?.tests.length, 1);
  const crashed = watchResults(tmp, "w.xml");
  fs.writeFileSync(file, `${xml} `);
  assert.match(crashed(1)?.errors[0], /command failed, but the results show no failed test/);
});

const H = "b".repeat(40);
const B = "a".repeat(40);
const side = (tests, over = {}) => ({ commit: H, scope: null, origin: "run", format: "playwright", errors: [], tests: Object.entries(tests).map(([name, status]) => ({ name, status })), ...over });
const manifest = (results, entries) => ({
  version: 1,
  base: { ref: "origin/main", sha: B },
  head: H,
  entries: entries ?? [{ id: "e", kind: "cli", claim: "The command prints 5.", status: "PROVEN", source: "run", run_status: "PROVEN", reason: "It prints 5.", head: H, files: [], media: [], data: {} }],
  ...(results ? { results } : {}),
});
const render = (m) => renderManifest(m, { root: process.cwd(), currentHead: H }).markdown;

test("the scoreboard follows the claims table and lists every test that did not simply pass", () => {
  const md = render(
    manifest({
      base: side({ same: "passed", fixed: "failed", removed: "passed", broke: "passed" }, { commit: B }),
      head: side({ same: "passed", fixed: "passed", broke: "failed", wobbly: "flaky", off: "skipped", added: "passed" }),
    }),
  );
  assert.match(md, /\| 1 \| The command prints 5\. \|.*\|\n\n### Test results\n/);
  assert.ok(md.indexOf("### Test results") < md.indexOf("### 1."));
  assert.match(md, /^\| Base branch \(`aaaaaaa`\) \| 3 \| 1 \| 0 \| 0 \|$/m);
  assert.match(md, /^\| This pull request \(`bbbbbbb`\) \| 3 \| 1 \| 1 \| 1 \|$/m);
  assert.match(md, /^\| `broke` \| ✅ Passed \| ❌ Failed \|\n\| `wobbly` \| — \| 🔁 Passed on retry \|\n\| `fixed` \| ❌ Failed \| ✅ Passed \|$/m);
  for (const row of ["| `removed` | ✅ Passed | — |", "| `added` | — | ✅ Passed |", "| `off` | — | ⏭️ Skipped |"]) assert.ok(md.includes(row), row);
  assert.match(md, /<details><summary>Other tests that passed \(1\)<\/summary>\n\n- `same`\n/);
  assert.match(md, /evidence-kit ran these tests\. Nobody recorded if these results cover all the tests\./);
  assert.doesNotMatch(md, /No full test results/);
  assert.equal(parseMarker(md)?.test_failures, 1);
});

test("scope, origin and stale commits are visible", () => {
  // The base ran only some tests, so a test that is missing there is not news.
  const md = render(manifest({ base: side({ a: "failed" }, { commit: B, scope: "some" }), head: side({ a: "passed", b: "passed" }, { scope: "all", origin: "import" }) }));
  assert.doesNotMatch(md, /\| `b` \|/);
  assert.match(md, /^- Base branch: evidence-kit ran these tests\. These results cover only some of the tests\.$/m);
  assert.match(md, /^- This pull request: The agent imported these results\. evidence-kit did not run the tests\. The agent says that they are all the tests\.$/m);
  const old = render(manifest({ base: side({ a: "passed" }, { commit: "d".repeat(40) }), head: side({ a: "passed" }, { commit: "e".repeat(40) }) }));
  assert.match(old, /> ⚠️ These test results are from an older commit \(`eeeeeee`\)\./);
  assert.match(old, /> ⚠️ The base results are from another commit \(`ddddddd`\)/);
});

test("without results the report says so, and not when no evidence is needed", () => {
  const md = render(manifest(null));
  assert.match(md, /\*\*The claim is proven by a run\.\*\*\n\nNo full test results were provided\. This report covers only the claims below\.\n/);
  assert.equal(parseMarker(md)?.test_failures, null);
  const none = [{ id: "none", kind: "none", claim: "No evidence needed", status: "SKIPPED", source: "agent", reason: "Docs only", head: H, files: [], media: [], data: {} }];
  assert.doesNotMatch(render(manifest(null, none)), /full test results/);
  assert.match(render(manifest({ head: side({ a: "failed" }) }, none)), /### Test results/, "results that exist are never hidden");
});

test("zero tests never look like a pass", () => {
  const md = render(manifest({ head: side({}, { errors: ["Error: No tests found"] }) }));
  assert.match(md, /\| This pull request \(`bbbbbbb`\) \| \*\*No tests ran\*\* \|/);
  assert.match(md, /reported a problem outside the tests\.\n>\n> - `Error: No tests found`/);
  assert.equal(parseMarker(md)?.test_failures, 1);
});

test("test names and messages cannot break out of the report", () => {
  const hostile = "a | b \\| c `x` @someone #1 <img src=x> <!-- evidence-kit:end --> </details>";
  const r = from(
    `<testsuites><testsuite name="s" failures="1"><testcase classname="c" name="${hostile.replace(/&/g, "&amp;").replace(/</g, "&lt;")}&#13;&#10;| next | row |">
     <failure message="@someone broke it"><![CDATA[\`\`\`\n</details> token=abcdef123456 AKIAABCDEFGHIJKLMNOP]]></failure></testcase></testsuite></testsuites>`,
  );
  const md = render(manifest({ head: { ...side({}), ...r } }));
  assert.doesNotMatch(md, /abcdef123456|AKIAABCD/);
  const row = md.split("\n").find((l) => l.includes("next")) ?? "";
  assert.ok(row.startsWith("| ``c › a \\| b \\\\\\| c `x` @someone"), row);
  assert.match(row, /\\\| next \\\| row \\\|`` \| ❌ Failed \|$/);
  assert.match(md, /\n````text\n@someone broke it\n```\n<\/details> token=\[REDACTED\]/, "the fence is longer than the one in the message");
  assert.equal(cell(code("a\\|b")), "`a\\\\\\|b`");
});

test("a long test list never pushes out a claim, and the report says what is missing", () => {
  const many = (n, status) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`suite › a test with a rather long name, number ${i}`, status]));
  const entry = (i, size) => ({ id: `e${i}`, kind: "cli", claim: `Claim number ${i}.`, status: "PROVEN", source: "run", run_status: "PROVEN", reason: "It works.", head: H, files: [], media: [], data: { command: "x", exit: 0, expect_output: "x", output: "y".repeat(size) } });
  const big = manifest({ head: side(many(5000, "failed")) }, [entry(1, 30000), entry(2, 28000)]);
  const md = render(big);
  assert.ok(md.length <= 65000, String(md.length));
  assert.ok(md.length > 60000, "the scoreboard uses the room that is left");
  for (const part of ["### 1. Claim number 1", "### 2. Claim number 2", "Made with evidence-kit"]) assert.ok(md.includes(part), part);
  assert.equal(md.split("y").length - 1 >= 58000, true, "the claims' own output is not shortened");
  const listed = md.match(/^\| `suite/gm)?.length ?? 0;
  const [, hidden, total, failed] = md.match(/\*\*(\d+) of the (\d+) tests are not listed here,\*\* .* (\d+) of them failed/)?.map(Number) ?? [];
  assert.deepEqual([listed + hidden, total, failed], [5000, 5000, hidden]);
  const passing = render(manifest({ head: side(many(5000, "passed")) }));
  const shown = passing.match(/^- `suite/gm)?.length ?? 0;
  assert.ok(shown > 0);
  assert.match(passing, new RegExp(`\\*\\*${5000 - shown} of the 5000 tests are not listed here,\\*\\*`));
});

test("a claim takes its status from named tests", () => {
  const results = (head, base) => ({ head: side(head), ...(base ? { base: side(base, { commit: B }) } : {}) });
  const status = (r, names, failsOnBase) => claimFromTests(r, names, { failsOnBase }).status;
  assert.equal(status(results({ a: "passed", b: "passed", c: "failed" }), ["a", "b"]), "PROVEN");
  assert.equal(status(results({ a: "passed", b: "failed" }), ["a", "b"]), "FAILED");
  assert.equal(status(results({ a: "skipped", b: "failed" }), ["a", "b"]), "FAILED");
  for (const st of ["skipped", "flaky"]) assert.equal(status(results({ a: "passed", b: st }), ["a", "b"]), "NOT-EVIDENCED", st);
  assert.equal(status(results({ a: "passed" }), ["a", "gone"]), "NOT-EVIDENCED");
  // Bug fixes: the tests must also fail on the base.
  assert.equal(status(results({ a: "passed" }, { a: "failed" }), ["a"], true), "PROVEN");
  for (const base of [{ a: "passed" }, { a: "flaky" }, { a: "skipped" }, {}, null]) assert.equal(status(results({ a: "passed" }, base), ["a"], true), "NOT-EVIDENCED", JSON.stringify(base));
  assert.equal(status(results({ a: "passed", b: "passed" }, { a: "failed", b: "passed" }), ["a", "b"], true), "NOT-EVIDENCED");
  assert.equal(status(results({ a: "failed" }, { a: "failed" }), ["a"], true), "FAILED");
});

test("an unknown or ambiguous test name is an error with close matches", () => {
  const tests = ["chromium › cart › adds an item", "firefox › cart › adds an item", "a.test.js › cart > removes an item", "twice (1)", "twice (2)"].map((name) => ({ name, status: "passed" }));
  assert.equal(findTest(tests, "removes an item"), "a.test.js › cart > removes an item");
  assert.throws(() => findTest(tests, "adds an item"), /is the name of 2 tests[\s\S]*chromium[\s\S]*firefox/);
  assert.throws(() => findTest(tests, "twice"), /is the name of 2 tests/);
  assert.throws(() => findTest(tests, "removes an itme"), /No test named "removes an itme"[\s\S]*Close matches:\n {2}a\.test\.js › cart > removes an item/);
  assert.throws(() => findTest(tests, ""), /No test named/);
});

test("new results for the same commit are added when evidence-kit ran them, so no failure gets lost", () => {
  const m = manifest({ head: side({ a: "failed", b: "passed" }) });
  storeResults(m, { head: side({ b: "failed" }, { scope: "some" }) }, { merge: true });
  assert.deepEqual(m.results.head.tests.map((t) => t.status), ["failed", "failed"]);
  assert.equal(m.results.head.scope, null);
  storeResults(m, { head: side({ b: "passed" }, { origin: "import" }) });
  assert.deepEqual(m.results.head.tests.map((t) => t.name), ["b"], "an import replaces that side");
  storeResults(m, { head: side({ c: "passed" }, { commit: "c".repeat(40) }) }, { merge: true });
  assert.deepEqual(m.results.head.tests.map((t) => t.name), ["c"], "another commit replaces that side");
  assert.throws(() => storeResults(manifest(null), { base: side({}) }), /no test results for this branch/);
});

test("the gate turns red for test failures only when the repo opted in", () => {
  const gate = { require_current: true, allow_failed: false, skip_label: "no-evidence" };
  const body = render(manifest({ head: side({ a: "failed", b: "failed" }) }));
  const at = (g, b = body) => evaluate({ prHead: H, comments: [{ body: b, html_url: "u", created_at: "2026-01-01" }], gate: g });
  assert.equal(at(gate).state, "success");
  const red = at({ ...gate, fail_on_test_failures: true });
  assert.deepEqual([red.state, red.reason], ["failure", "The test results have 2 failures on this pull request."]);
  assert.equal(at({ ...gate, fail_on_test_failures: true }, render(manifest({ head: side({ a: "passed" }) }))).state, "success");
  assert.equal(at({ ...gate, fail_on_test_failures: true }, render(manifest(null))).state, "success", "missing results are not an error");
});

test("the CLI imports results, reads what regress and run write, and updates linked claims", () => {
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  const sh = (cmd) => execFileSync("bash", ["-c", cmd], { cwd: repo, encoding: "utf8" });
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const ek = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const state = () => JSON.parse(ek("status", "--json").out);
  sh(`git init -q -b main && git config user.email t@t && git config user.name t
      mkdir tests && echo 'export const add = (a, b) => a - b;' > add.mjs
      echo '{"base":"main","test":"node --test --test-reporter=junit --test-reporter-destination=out.xml {files}","test_results":"out.xml"}' > .evidence.json
      printf 'out.xml\\n.evidence/\\n' > .gitignore
      echo 'import {test} from "node:test"; test("other", () => { throw new Error("no") });' > tests/other.test.mjs
      git add -A && git commit -qm init && git checkout -qb fix
      echo 'export const add = (a, b) => a + b;' > add.mjs
      printf 'import {test} from "node:test"; import assert from "node:assert"; import {add} from "../add.mjs";\\ntest("adds", () => assert.equal(add(2, 3), 5));\\n' > tests/add.test.mjs
      git add -A && git commit -qm fix`);
  const base = sh("git rev-parse main").trim();
  const head = sh("git rev-parse HEAD").trim();

  const r = ek("regress", "--claim", "The sum is right.", "--tests", "tests/add.test.mjs");
  assert.equal(r.code, 0, r.err);
  let { results } = state();
  assert.deepEqual([results.base.commit, results.base.scope, results.base.origin, results.base.tests[0].status], [base, "some", "run", "failed"]);
  assert.deepEqual([results.head.commit, results.head.scope, results.head.tests[0].status], [head, "some", "passed"]);
  assert.match(ek("render").out, /These results cover only some of the tests\./);

  // A run of all the tests adds the failure that the regression check did not see.
  const all = "node --test --test-reporter=junit --test-reporter-destination=out.xml tests/*.mjs";
  assert.equal(ek("run", "--kind", "test", "--claim", "The tests run.", "--expect-exit", "any", "--scope", "all", "--", all).code, 0);
  ({ results } = state());
  assert.deepEqual([results.head.scope, results.head.tests.map((t) => `${t.name} ${t.status}`).sort()], ["all", ["adds passed", "other failed"]]);

  // A test run that writes no file, and other kinds of run, never pick up the old one.
  const quiet = ek("run", "--kind", "test", "--claim", "Nothing.", "--", "true");
  assert.equal(quiet.code, 0);
  assert.match(quiet.err, /did not write out\.xml/);
  assert.doesNotMatch(ek("run", "--kind", "cli", "--claim", "Something.", "--", `${all}; true`).err, /test results for this branch/);

  // A claim from named tests, which a new import updates.
  const link = ek("results", "--id", "linked", "--claim", "The sum of two numbers is right.", "--test", "adds", "--fails-on-base");
  assert.equal(link.code, 0, link.err);
  assert.match(link.out, /^PROVEN: The named test fails on the base branch and passes on this pull request\./);
  const entry = () => state().entries.find((e) => e.id === "linked");
  assert.deepEqual([entry().source, entry().run_status, entry().head], ["run", "PROVEN", head]);
  assert.equal(ek("results", "--claim", "X.", "--test", "addz").code, 1);
  fs.writeFileSync(path.join(repo, "new.xml"), '<testsuites><testsuite name="s" failures="1"><testcase name="adds" classname="test"><failure message="no"/></testcase></testsuite></testsuites>');
  const wrongName = ek("results", "--file", "new.xml", "--commit", base);
  assert.equal(wrongName.code, 0, wrongName.err);
  assert.equal(entry().status, "NOT-EVIDENCED", "the test is now called \"s › adds\"");
  assert.equal(entry().head, base, "the claim is as old as its results");
  assert.match(ek("render").out, /These test results are from an older commit/);
  fs.writeFileSync(path.join(repo, "new.xml"), '<testsuites><testsuite failures="1"><testcase name="adds" classname="test"><failure message="no"/></testcase></testsuite></testsuites>');
  assert.match(ek("results", "--file", "new.xml").err, /updated from the test results: NOT-EVIDENCED → FAILED \[linked\]/);
  assert.equal(ek("set", "linked", "--status", "PROVEN").code, 1, "a claim from the results is measured");

  // An unreadable file is an error, but the check that ran is kept.
  const bad = ek("run", "--kind", "test", "--id", "cut", "--claim", "The tests end.", "--", "echo '<testsuites><testsuite>' > out.xml");
  assert.equal(bad.code, 1);
  assert.match(bad.err, /The check is recorded, but its test results are not\. .*cut off/);
  assert.equal(state().entries.some((e) => e.id === "cut"), true);
  assert.equal(entry().status, "FAILED", "the earlier results are still there");
});
