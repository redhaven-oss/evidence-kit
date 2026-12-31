import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../lib/classify.mjs";
import { evaluate } from "../lib/gate.mjs";
import { globToRegExp } from "../lib/glob.mjs";
import { mask } from "../lib/mask.mjs";
import { healBody, linkUploads, stripMedia } from "../lib/post.mjs";
import { block, cell, code, parseMarker, renderManifest, verdict as summaryLine } from "../lib/render.mjs";
import { entryWarnings, proseWarnings, sentences, wordCount } from "../lib/prose.mjs";
import { extractValue, verdict } from "../lib/bench.mjs";
import { mannWhitney, median, percentile, summarize } from "../lib/stats.mjs";
import { buildTestCommand } from "../lib/regress.mjs";
import { cleanTerminal, truncateLines } from "../lib/transcript.mjs";
import { buildScreenplay } from "../lib/ui.mjs";

test("mask hides common secrets and env values", () => {
  const env = { MY_API_TOKEN: "supersecretvalue123" };
  const input = [
    "Authorization: Bearer abc.def.ghijklmnop",
    "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    'password: "hunter22"',
    "using supersecretvalue123 now",
    "AKIAABCDEFGHIJKLMNOP",
    "postgres://user:pa55word@db:5432/app",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  ].join("\n");
  const { text, count } = mask(input, { env, home: "/home/someone" });
  assert.ok(count >= 6, `count ${count}`);
  assert.doesNotMatch(text, /abc\.def/);
  assert.doesNotMatch(text, /ghp_/);
  assert.doesNotMatch(text, /hunter22/);
  assert.doesNotMatch(text, /supersecretvalue123/);
  assert.doesNotMatch(text, /AKIAABCD/);
  assert.doesNotMatch(text, /pa55word/);
  assert.doesNotMatch(text, /eyJhbGci/);
  assert.match(text, /postgres:\/\/user:\[REDACTED\]@db/);
});

test("mask replaces the home directory", () => {
  assert.equal(mask("/home/someone/proj/a.js", { env: {}, home: "/home/someone" }).text, "~/proj/a.js");
});

test("stats", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  const s = summarize([10, 12, 11]);
  assert.equal(s.n, 3);
  assert.equal(s.min, 10);
  const far = mannWhitney([10, 11, 12, 13, 14, 15, 16, 17], [30, 31, 32, 33, 34, 35, 36, 37]);
  assert.ok(far.p < 0.01, `p=${far.p}`);
  const same = mannWhitney([10, 12, 11, 13, 12, 11], [11, 12, 10, 13, 12, 11]);
  assert.ok(same.p > 0.3, `p=${same.p}`);
});

test("benchmark verdicts", () => {
  const base = { median: 100 };
  assert.equal(verdict({ base, head: { median: 70 }, p: 0.001, expect: "lower", minChange: 20 }).status, "PROVEN");
  assert.equal(verdict({ base, head: { median: 90 }, p: 0.001, expect: "lower", minChange: 20 }).status, "NOT-EVIDENCED");
  assert.equal(verdict({ base, head: { median: 130 }, p: 0.001, expect: "lower", minChange: 20 }).status, "FAILED");
  assert.equal(verdict({ base, head: { median: 102 }, p: 0.5, expect: "same", minChange: 5 }).status, "PROVEN");
  assert.equal(verdict({ base, head: { median: 120 }, p: 0.001, expect: "same", minChange: 5 }).status, "FAILED");
  assert.equal(verdict({ base, head: { median: 120 }, p: 0.5 }).status, "MEASURED");
});

test("extractValue", () => {
  assert.equal(extractValue("ops: 1,234.5\nfinal 42"), 42);
  assert.equal(extractValue("BenchmarkParse-8  1000  1532 ns/op  256 B/op", "([0-9.]+) B/op"), 256);
  assert.ok(Number.isNaN(extractValue("nothing here")));
});

test("glob", () => {
  assert.ok(globToRegExp("**/*.tsx").test("src/a/b.tsx"));
  assert.ok(globToRegExp("**/*.tsx").test("b.tsx"));
  assert.ok(globToRegExp("docs/**").test("docs/x/y.md"));
  assert.ok(!globToRegExp("docs/**").test("src/docs.md"));
  assert.ok(globToRegExp("**/{components,pages}/**").test("app/components/Button.ts"));
  assert.ok(globToRegExp("LICENSE*").test("LICENSE.md"));
});

test("classify suggests the right kinds", () => {
  const ui = classify({ files: ["src/components/Filter.tsx", "src/components/Filter.test.tsx"], text: "Add status filter" });
  assert.ok(ui.suggestions.some((s) => s.kind === "video"));
  assert.ok(!ui.files_by_kind.ui.includes("src/components/Filter.test.tsx"));

  const fix = classify({ files: ["src/import/csv.ts", "tests/import/empty.test.ts"], text: "fix: crash on empty CSV" });
  assert.ok(fix.suggestions.some((s) => s.kind === "regression"));

  const perf = classify({ files: ["src/export.ts"], text: "perf: stream rows instead of buffering" });
  assert.ok(perf.suggestions.some((s) => s.kind === "benchmark"));

  const docs = classify({ files: ["README.md", "docs/setup.md"], text: "docs" });
  assert.equal(docs.suggestions[0].kind, "none");

  const cli = classify({ files: ["cmd/tool/main.go"], text: "add --json flag" });
  assert.ok(cli.suggestions.some((s) => s.kind === "cli"));

  const deps = classify({ files: ["package.json", "package-lock.json"], text: "bump vite" });
  assert.ok(deps.suggestions.some((s) => s.kind === "build"));
});

test("markdown escaping helpers", () => {
  assert.equal(cell("a|b\nc"), "a\\|b c");
  assert.equal(code("x"), "`x`");
  assert.equal(code("a `b` c"), "``a `b` c``");
  assert.match(block("has ``` inside"), /^````text/);
});

const sampleManifest = () => ({
  version: 1,
  branch: "feat",
  base: { ref: "origin/main", sha: "a".repeat(40) },
  head: "b".repeat(40),
  entries: [
    {
      id: "video-1",
      kind: "video",
      claim: "Filter shows archived projects",
      status: "PROVEN",
      reason: "final frame shows 3 archived",
      head: "b".repeat(40),
      files: [],
      media: [{ path: "/tmp/demo.mp4" }],
      data: { flow: ".evidence/flows/f.mjs", url: "http://localhost:3000" },
    },
    {
      id: "bench-1",
      kind: "benchmark",
      claim: "Export | faster",
      status: "PROVEN",
      reason: "median −40%",
      head: "b".repeat(40),
      files: [],
      media: [],
      data: {
        command: "node bench.mjs",
        mode: "time",
        unit: "ms",
        runs: 10,
        warmup: 1,
        expect: "lower",
        min_change: 20,
        base: { sha: "a".repeat(40), median: 2410, mean: 2420, p95: 2600, min: 2300, max: 2700, stddev: 90, samples: [2400, 2420] },
        head: { sha: "b".repeat(40), median: 1120, mean: 1130, p95: 1190, min: 1100, max: 1200, stddev: 30, samples: [1120, 1130] },
        p_value: 0.0002,
        machine: { platform: "linux", arch: "x64", ci: true },
      },
    },
    {
      id: "cli-1",
      kind: "cli",
      claim: "export prints a header",
      status: "PROVEN",
      reason: "exit 0",
      head: "b".repeat(40),
      files: [],
      media: [],
      data: { command: "tool export", exit: 0, ms: 120, output: "id,name\n1,a", lines: 2 },
    },
    {
      id: "shots",
      kind: "screenshots",
      claim: "Layout",
      status: "PROVEN",
      reason: "visible",
      head: "b".repeat(40),
      files: [],
      media: [
        { path: "/tmp/c-before-1440.png", screen: "Checkout", role: "before", width: 1440 },
        { path: "/tmp/c-after-1440.png", screen: "Checkout", role: "after", width: 1440 },
      ],
      data: {},
    },
  ],
});

test("render produces a marker, a table and attachment references", () => {
  const { markdown, attachments, statuses } = renderManifest(sampleManifest(), { root: process.cwd(), currentHead: "b".repeat(40) });
  assert.deepEqual(statuses, ["PROVEN", "PROVEN", "PROVEN", "PROVEN"]);
  assert.equal(attachments.length, 3);
  assert.match(markdown, /^<!-- evidence-kit:v1 head=b{40} statuses=PROVEN,PROVEN,PROVEN,PROVEN -->/);
  assert.match(markdown, /\| 2 \| Export \\\| faster \|/);
  assert.match(markdown, /^!\[\]\(\.\/1-demo\.mp4\)$/m);
  assert.match(markdown, /\| Checkout \| !\[Checkout before\]\(\.\/2-c-before-1440\.png\) \| !\[Checkout after\]\(\.\/3-c-after-1440\.png\) \|/);
  assert.match(markdown, /\| median \| 2\.41 s \| 1\.12 s \| −53\.5% \|/);
  // Layered: a plain verdict, a short claims table, and the details collapsed.
  // These entries do not say who gave the status (evidence-kit before 0.5.0), so they count as the agent's.
  assert.match(markdown, /^\*\*The agent reviewed all 4 claims\.\*\*$/m);
  assert.match(markdown, /^\| 1 \| Filter shows archived projects \| 👁️ Reviewed by the agent · video \|$/m);
  assert.doesNotMatch(markdown.replace(/^<!--.*$/gm, ""), /proven/i);
  assert.match(markdown, /^\| Median time \| 2\.41 s \| 1\.12 s \| −53\.5% \|$/m);
  assert.match(markdown, /<details><summary>Technical details<\/summary>\n\n```console\n\$ tool export/);
  assert.match(markdown, /^<sub>Evidence for commit `bbbbbbb`, compared with `origin\/main` at `aaaaaaa`\. Made with evidence-kit\.<\/sub>$/m);
  assert.doesNotMatch(markdown, /Re-run|\| Why \|/);
  const marker = parseMarker(markdown);
  assert.equal(marker?.head, "b".repeat(40));
  assert.equal(marker?.statuses.length, 4);
});

test("render a none entry", () => {
  const m = { ...sampleManifest(), entries: [{ id: "none", kind: "none", claim: "No evidence needed", status: "SKIPPED", reason: "docs only", head: "b".repeat(40), files: [], media: [], data: {} }] };
  const { markdown } = renderManifest(m, { root: process.cwd(), currentHead: "b".repeat(40) });
  assert.match(markdown, /\*\*No evidence is needed\.\*\* docs only/);
});

test("stripMedia and healBody", () => {
  const attachments = [{ src: "/tmp/a.mp4", name: "1-a.mp4" }];
  const stripped = stripMedia("x\n\n![](./1-a.mp4)\n", attachments, "token rejected");
  assert.match(stripped, /`1-a\.mp4` _\(not attached\)_/);
  assert.match(stripped, /token rejected/);

  const url = "https://github.com/user-attachments/assets/0b1c2d3e-aaaa-bbbb-cccc-111122223333";
  const appended = `## Evidence\n\n![](./1-a.mp4)\n\n<sub>evidence-kit · head x</sub>\n${url}\n`;
  const healed = healBody(appended, attachments);
  assert.equal(healed.healed, true);
  assert.match(healed.body, new RegExp(`!\\[\\]\\(${url}\\)`));
  assert.equal(healed.body.split(url).length - 1, 1);

  // The current footer.
  const current = healBody(`## Evidence\n\n![](./1-a.mp4)\n\n<sub>Evidence for commit \`x\`. Made with evidence-kit.</sub>\n${url}\n`, attachments);
  assert.equal(current.healed, true);
  assert.equal(current.body.split(url).length - 1, 1);

  const fine = healBody(`![](${url})`, attachments);
  assert.equal(fine.healed, false);
});

test("gate evaluate", () => {
  const head = "c".repeat(40);
  const gate = { require_current: true, allow_failed: false, skip_label: "no-evidence" };
  const comment = (h, statuses) => ({ body: `<!-- evidence-kit:v1 head=${h} statuses=${statuses} -->\n## Evidence`, html_url: "u", created_at: "2026-01-01" });
  assert.equal(evaluate({ prHead: head, comments: [], gate }).state, "pending");
  assert.equal(evaluate({ prHead: head, labels: ["no-evidence"], comments: [], gate }).ok, true);
  assert.equal(evaluate({ prHead: head, comments: [comment(head, "PROVEN,MEASURED")], gate }).ok, true);
  assert.equal(evaluate({ prHead: head, comments: [comment("d".repeat(40), "PROVEN")], gate }).state, "pending");
  assert.equal(evaluate({ prHead: head, comments: [comment(head, "PROVEN,FAILED")], gate }).state, "failure");
  assert.equal(evaluate({ prHead: head, comments: [comment(head, "PROVEN,FAILED")], gate: { ...gate, allow_failed: true } }).ok, true);
  assert.equal(evaluate({ prHead: head, comments: [comment(head, "SKIPPED")], gate }).reason, "No evidence is needed for this change.");
});

test("gate evaluate reads pull request artifacts", () => {
  const head = "c".repeat(40);
  const gate = { require_current: true, allow_failed: false, skip_label: "no-evidence" };
  const doc = (h, statuses, at) => ({ body: `<!-- evidence-kit:v1 head=${h} statuses=${statuses} -->\n## Evidence`, html_url: "pr", updated_at: at, created_at: at });
  // An artifact for the current head passes, and wins over a stale comment.
  const r = evaluate({ prHead: head, comments: [doc("d".repeat(40), "FAILED", "2026-01-02")], artifacts: [doc(head, "PROVEN", "2026-01-01")], gate });
  assert.equal(r.ok, true);
  assert.equal(r.reason, "The claim is proven.");
  // Two current documents: the newer one decides.
  const both = evaluate({ prHead: head, comments: [doc(head, "FAILED", "2026-01-01")], artifacts: [doc(head, "PROVEN", "2026-01-03")], gate });
  assert.equal(both.ok, true);
  // When artifacts cannot be read and nothing else is found, the reason says so.
  const none = evaluate({ prHead: head, comments: [], artifacts: [], artifactError: "HTTP 403", gate });
  assert.equal(none.ok, false);
  assert.match(none.reason, /could not read pull request artifacts \(HTTP 403\)/);
  assert.ok(none.reason.length <= 139);
});

test("uploaded media links: a video becomes a bare URL, an image keeps its alt text", () => {
  const md = "Intro\n\n![](./1-demo.mp4)\n\n![The page](./2-page.png)\n";
  const out = linkUploads(md, [
    { name: "1-demo.mp4", url: "https://github.com/user-attachments/assets/v" },
    { name: "2-page.png", url: "https://github.com/user-attachments/assets/p" },
  ]);
  assert.equal(out, "Intro\n\nhttps://github.com/user-attachments/assets/v\n\n![The page](https://github.com/user-attachments/assets/p)\n");
});

test("transcript helpers", () => {
  assert.equal(cleanTerminal("\x1b[32mok\x1b[0m"), "ok");
  assert.equal(cleanTerminal("10%\r50%\r100%"), "100%");
  const t = truncateLines(Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n"), 10);
  assert.equal(t.truncated, true);
  assert.match(t.text, /90 lines omitted/);
});

test("buildTestCommand", () => {
  assert.equal(buildTestCommand("npx vitest run {files}", ["a b.ts", "c.ts"]), "npx vitest run 'a b.ts' c.ts");
  assert.equal(buildTestCommand("pytest -q", ["t.py"]), "pytest -q t.py");
});

test("buildScreenplay maps marks onto the recording clock", () => {
  const t0 = 1000;
  const sp = buildScreenplay({
    recording: { path: "raw.webm", events: [] },
    durationMs: 8000,
    video: { width: 1440, height: 900 },
    viewport: { width: 1440, height: 900 },
    marks: {
      captions: [
        { epoch: 1001, text: "Open filters." },
        { epoch: 1003, text: "Pick Archived." },
      ],
      highlights: [{ epoch: 1004, ms: 1800, box: { x: 100, y: 100, width: 200, height: 40 } }],
      redactions: [{ epoch: 1002, box: { x: 10, y: 10, width: 100, height: 20 }, pad: 6 }],
      camera: [
        { epoch: 1005, center: { x: 400, y: 300 }, zoom: 1.5 },
        { epoch: 1006.5, center: null, zoom: 1 },
      ],
    },
    t0,
    renderWidth: 1280,
    fps: 30,
    accent: "#4a8fff",
  });
  assert.deepEqual(sp.edit.captions.map((c) => [c.start_ms, c.end_ms]), [
    [1000, 3000],
    [3000, 5600],
  ]);
  assert.equal(sp.edit.redactions[0].start_ms, 1800);
  assert.equal(sp.edit.redactions[0].end_ms, 8000);
  assert.equal(sp.edit.camera[0].at_ms, 0);
  assert.equal(sp.edit.camera.length, 3);
  assert.equal(sp.render.width, 1280);
  assert.equal(sp.edit.cover.at_ms, 7850);
});

test("the verdict puts the most important result first, in plain words", () => {
  assert.equal(summaryLine(["PROVEN"]), "**The claim is proven.**");
  assert.equal(summaryLine(["PROVEN", "PROVEN"]), "**Both claims are proven.**");
  assert.equal(summaryLine(["PROVEN", "PROVEN", "PROVEN"]), "**All 3 claims are proven.**");
  assert.equal(summaryLine(["PROVEN", "FAILED", "NOT-EVIDENCED", "PROVEN"]), "**1 claim failed.** 1 claim is not proven. 2 claims are proven.");
  assert.equal(summaryLine(["MEASURED", "SKIPPED"]), "**1 claim is measured, with no goal to pass or fail.** 1 claim needs no evidence.");
});

test("the verdict separates what a run proved from what the agent reviewed", () => {
  assert.equal(summaryLine(["PROVEN", "PROVEN", "PROVEN"], ["run", "run", "agent"]), "**2 claims are proven by a run.** The agent reviewed 1 claim.");
  assert.equal(summaryLine(["PROVEN"], ["run"]), "**The claim is proven by a run.**");
  assert.equal(summaryLine(["PROVEN", "PROVEN"], ["agent", "agent"]), "**The agent reviewed both claims.**");
  assert.equal(summaryLine(["NOT-EVIDENCED", "NOT-EVIDENCED"], ["agent", "run"]), "**1 claim is not proven.** 1 claim has no clear evidence.");
  for (const st of ["PROVEN", "FAILED", "NOT-EVIDENCED", "MEASURED", "SKIPPED"]) assert.doesNotMatch(summaryLine([st, "FAILED"], ["agent", "agent"]), /proven/, st);
});

const oneEntry = (over) => {
  const h = "b".repeat(40);
  const entry = { id: "e", kind: "cli", claim: "The command prints 5.", status: "PROVEN", source: "run", run_status: "PROVEN", reason: "It prints 5.", head: h, files: [], media: [], data: {}, ...over };
  return renderManifest({ version: 1, base: { ref: "origin/main", sha: "a".repeat(40) }, head: h, entries: [entry] }, { root: process.cwd(), currentHead: h }).markdown;
};

test("the report says who gave the result, in the table and in the hidden comments", () => {
  const run = oneEntry({});
  assert.match(run, /^<!-- evidence-kit:v1 head=b{40} statuses=PROVEN -->\n<!-- evidence-kit-detail:v1 by=run -->\n/);
  assert.equal(run.split("evidence-kit:v1").length, 2, "the second comment does not hold the marker text");
  assert.match(run, /\| ✅ Proven by a run · command output \|/);
  assert.deepEqual(parseMarker(run)?.by, ["run"]);
  for (const status of ["PROVEN", "FAILED", "NOT-EVIDENCED", "MEASURED"]) {
    const agent = oneEntry({ source: "agent", run_status: undefined, status });
    assert.doesNotMatch(agent.replace(/^<!--.*$/gm, ""), /proven/i, status);
    assert.match(agent, new RegExp(`statuses=${status} -->\n<!-- evidence-kit-detail:v1 by=agent -->`));
  }
});

test("the report says when the agent lowered a result, and when nothing checked the output", () => {
  assert.match(oneEntry({ status: "NOT-EVIDENCED" }), /^\*\*Lowered by the agent:\*\* The run gave "Proven"\. The agent changed the result to "Not proven"\.$/m);
  assert.doesNotMatch(oneEntry({}), /Lowered by the agent/);
  const visible = (md) => md.slice(0, md.indexOf("<details>"));
  assert.match(visible(oneEntry({ data: { exit: 0, expect_exit: 0, expect_output: null } })), /The run checked only the exit code\. It did not check the output\./);
  assert.match(visible(oneEntry({ data: { exit: 3, expect_exit: null, expect_output: null } })), /The run did not check the exit code or the output\./);
  assert.doesNotMatch(oneEntry({ data: { exit: 0, expect_exit: 0, expect_output: "^5$" } }), /Not checked/);
});

test("the original claim of a changed measured entry is under Technical details", () => {
  const md = oneEntry({ original_claim: "The command prints 4." });
  assert.match(md, /<details><summary>Technical details<\/summary>\n\nThe claim when the check ran: The command prints 4\./);
  assert.doesNotMatch(oneEntry({ original_claim: "The command prints 5." }), /when the check ran/);
});

test("the gate says who gave the result, and keeps the old text for a report without the second comment", () => {
  const head = "c".repeat(40);
  const gate = { require_current: true, allow_failed: false, skip_label: "no-evidence" };
  const reason = (statuses, detail) =>
    evaluate({ prHead: head, comments: [{ body: `<!-- evidence-kit:v1 head=${head} statuses=${statuses} -->\n${detail}## Evidence`, html_url: "u", created_at: "2026-01-01" }], gate });
  const by = (x) => `<!-- evidence-kit-detail:v1 by=${x} -->\n`;
  assert.equal(reason("PROVEN,PROVEN,PROVEN", "").reason, "All 3 claims are proven.");
  assert.equal(reason("PROVEN,NOT-EVIDENCED", "").reason, "Claims: 1 proven, 1 not proven.");
  assert.equal(reason("PROVEN,PROVEN,PROVEN", by("run,run,run")).reason, "All 3 claims are proven by a run.");
  assert.equal(reason("PROVEN,PROVEN,PROVEN", by("run,agent,run")).reason, "2 claims are proven by a run. The agent reviewed 1 claim.");
  assert.equal(reason("PROVEN,NOT-EVIDENCED,PROVEN", by("run,agent,agent")).reason, "Claims: 1 proven by a run, 1 without clear evidence, 1 reviewed by the agent.");
  assert.equal(reason("PROVEN,PROVEN", by("run")).reason, "Both claims are proven.", "a comment that does not fit the marker is ignored");
  assert.equal(reason("PROVEN", `text\n${by("run")}`).reason, "The claim is proven.", "only the comment right after the marker counts");
  for (const x of ["", by("agent,run")]) assert.equal(reason("PROVEN,FAILED", x).state, "failure", "the state does not change");
});

test("a reason with several lines renders as numbered steps, with a label by status", () => {
  const h = "b".repeat(40);
  const entry = (over) => ({ id: "v", kind: "video", claim: "You can undo the delete.", head: h, files: [], media: [], data: {}, ...over });
  const m = (e) => ({ version: 1, base: { ref: "origin/main", sha: "a".repeat(40) }, head: h, entries: [e] });
  const steps = renderManifest(m(entry({ status: "PROVEN", reason: "1. The task goes away.\n2. Undo brings it back." })), { root: process.cwd(), currentHead: h }).markdown;
  assert.match(steps, /\*\*What it shows\*\*\n\n1\. The task goes away\.\n2\. Undo brings it back\./);
  assert.match(steps, /^### 1\. You can undo the delete$/m, "no full stop in the heading");
  const failed = renderManifest(m(entry({ status: "FAILED", reason: "The task stays deleted." })), { root: process.cwd(), currentHead: h }).markdown;
  assert.match(failed, /\*\*What went wrong:\*\* The task stays deleted\./);
  assert.match(failed, /^\*\*1 claim failed\.\*\*$/m);
});

test("prose checks follow the STE-based writing rules", () => {
  assert.deepEqual(sentences("One fact. Two facts!\n3. A step"), ["One fact.", "Two facts!", "A step"]);
  assert.equal(wordCount("You can undo \"Delete task\" — now."), 6);
  assert.deepEqual(proseWarnings("You can undo \"Delete task\".", "claim"), []);
  assert.deepEqual(proseWarnings("GET /api/tasks returns open tasks first.", "claim"), []);
  const long = "Choosing Delete task hides the task and shows an Undo message; Undo brings it back (still there after reload), and letting the message time out deletes it.";
  const w = proseWarnings(long, "claim");
  assert.ok(w.some((x) => /semicolon/.test(x)) && w.some((x) => /limit is 20/.test(x)), w.join("\n"));
  assert.match(proseWarnings("Filters work. Sorting works.", "claim")[0], /2 sentences/);
  assert.match(proseWarnings("exit 0, output matched /1 passed/", "reason")[0], /an exit code/);
  assert.match(proseWarnings("The test in e2e/records.spec.ts passes.", "reason")[0], /a file path/);
  assert.deepEqual(proseWarnings("The run used e2e/records.spec.ts and exit 0.", "notes"), [], "notes may hold technical words");
  assert.deepEqual(entryWarnings({ claim: "Export is faster.", reason: "The median went down by 40.0%. The difference is statistically significant." }), []);
});

test("evidence-kit's own reasons pass its writing rules", () => {
  const reasons = [
    verdict({ base: { median: 100 }, head: { median: 70 }, p: 0.001, expect: "lower", minChange: 20 }),
    verdict({ base: { median: 100 }, head: { median: 90 }, p: 0.2, expect: "lower", minChange: 20 }),
    verdict({ base: { median: 100 }, head: { median: 130 }, p: 0.001, expect: "lower", minChange: 20 }),
    verdict({ base: { median: 100 }, head: { median: 102 }, p: 0.5, expect: "same", minChange: 5 }),
    verdict({ base: { median: 100 }, head: { median: 120 }, p: 0.5 }),
  ].map((v) => v.reason);
  for (const r of reasons) assert.deepEqual(proseWarnings(r, "reason"), [], r);
});
