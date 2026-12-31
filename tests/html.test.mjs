// render --html: one file that opens offline, with everything in it and nothing that runs.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderHtml } from "../lib/html.mjs";
import { renderManifest } from "../lib/render.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ek-html-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const H = "b".repeat(40);
const B = "a".repeat(40);
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const file = (name, data) => {
  fs.writeFileSync(path.join(tmp, name), data);
  return path.join(tmp, name);
};
const EVIL = `<script>alert(1)</script> **bold** \`tick\` [link](https://evil.example/x) ![i](https://evil.example/i.png) | </details> "'>&#60;b&#62;`;
const entry = (over) => ({ id: "e", kind: "cli", claim: "The command prints 5.", status: "PROVEN", source: "run", run_status: "PROVEN", reason: "It prints 5.", head: H, files: [], media: [], data: {}, ...over });
const manifest = (entries, results) => ({ version: 1, branch: "fix", base: { ref: "origin/main", sha: B }, head: H, entries, ...(results ? { results } : {}) });
const html = (m) => renderHtml(m, { root: process.cwd(), currentHead: H }).html;
const noTags = (s) =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

test("media are embedded, and the file loads nothing", () => {
  const m = manifest([
    entry({ id: "v", kind: "video", source: "agent", media: [{ path: file("demo.mp4", "video") }], data: { flow: "f.mjs", url: "http://localhost:3000" } }),
    entry({ id: "s", kind: "screenshots", source: "agent", media: ["before", "after"].map((role) => ({ path: file(`${role}.png`, PNG), screen: "Cart", role })) }),
  ]);
  const out = html(m);
  assert.ok(out.includes(`<video controls src="data:video/mp4;base64,${Buffer.from("video").toString("base64")}"></video>`));
  assert.ok(out.includes(`<td><img alt="Cart before" src="data:image/png;base64,${PNG.toString("base64")}"></td>`));
  assert.match(out, /Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:;/);
  for (const [, url] of out.matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(url, /^data:/);
  assert.doesNotMatch(out, /<(script|link|iframe|a)\b|@import|url\(/);
  assert.throws(() => html(manifest([entry({ media: [{ path: path.join(tmp, "gone.png") }] })])), /Media file is missing/);
});

test("recorded text only shows; it is never markup", () => {
  const m = manifest(
    [
      entry({ claim: EVIL, original_claim: `was ${EVIL}`, notes: EVIL, reason: `${EVIL}\n${EVIL}`, rerun: `x\n\n</details>\n${EVIL}`, data: { command: EVIL, output: `\`\`\`\n${EVIL}`, exit: 0, expect_output: EVIL } }),
      entry({ kind: "screenshots", media: [{ path: file("e.png", PNG), screen: EVIL, role: "after" }] }),
      entry({ kind: "benchmark", data: { mode: "value", unit: EVIL, runs: 1, warmup: 0, base: { median: 1, samples: [1] }, head: { median: 2, samples: [2] } } }),
    ],
    { head: { commit: H, scope: null, origin: "import", format: "junit", errors: [EVIL], tests: [{ name: EVIL, status: "failed", message: EVIL }] } },
  );
  const out = html(m);
  const tags = new Set([...out.matchAll(/<\/?([a-z0-9]+)/g)].map((x) => x[1]));
  for (const bad of ["script", "a", "b"]) assert.ok(!tags.has(bad), bad);
  const count = (text) => out.split(text).length - 1;
  assert.ok(count("<details>") > 0);
  assert.equal(count("<details>"), count("</details>"));
  assert.equal(count("<img "), 1, "only the real screenshot");
  const seen = noTags(out).split(EVIL).length - 1;
  assert.ok(seen >= 14, `the text shows as it was recorded, in all ${seen} places`);
  // The same in the no-evidence report.
  assert.doesNotMatch(html(manifest([entry({ kind: "none", status: "SKIPPED", reason: EVIL })])), /<script|<strong>bold/);
});

test("the export has every test, the full commits and the same wording as the report", () => {
  const long = "n".repeat(300);
  const tests = Array.from({ length: 4000 }, (_, i) => ({ name: `suite › a test with a long name ${i}${i === 7 ? long : ""}`, status: i % 9 ? "passed" : "failed" }));
  const m = manifest([entry({})], { head: { commit: H, scope: "all", origin: "run", format: "playwright", errors: [], tests } });
  const out = html(m);
  const text = noTags(out);
  for (const t of tests) assert.ok(text.includes(t.name), t.name);
  assert.doesNotMatch(text, /not listed here|cut off/);
  for (const sha of [H, B]) assert.ok(text.includes(sha));
  for (const part of ["The claim is proven by a run.", "✅ Proven by a run · command output", "evidence-kit ran these tests. The agent says that they are all the tests."]) assert.ok(text.includes(part), part);
  // The Markdown report still has its limits, and does not say that the rest is somewhere else.
  const md = renderManifest(m, { root: process.cwd(), currentHead: H }).markdown;
  assert.match(md, /tests are not listed here,\*\* because the report has a size limit\./);
  const huge = manifest([1, 2, 3].map((i) => entry({ id: `e${i}`, notes: "word ".repeat(6000) })));
  const cut = renderManifest(huge, { root: process.cwd(), currentHead: H }).markdown;
  assert.ok(cut.length <= 65000);
  assert.match(cut, /_The report is cut off here, because GitHub limits its size\._\n$/);
  assert.doesNotMatch(cut + md, /artifact|full evidence|elsewhere/i);
});

test("render --html writes the file; render and render --out stay as they are", () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "evidence.mjs");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo);
  execFileSync("bash", ["-c", "git init -q -b main && git config user.email t@t && git config user.name t && git commit -q --allow-empty -m init"], { cwd: repo });
  const ek = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, SHOP_TOKEN: "invented-value-1" } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  ek("run", "--claim", "The command prints a token.", "--", "echo", "invented-value-1");
  assert.match(ek("render", "--html", "e.html"), /^Wrote e\.html \(0\.0 MB, 0 media file\(s\) embedded\)\.\n$/);
  const out = fs.readFileSync(path.join(repo, "e.html"), "utf8");
  assert.match(out, /^<!DOCTYPE html>/);
  assert.match(out, /\[REDACTED ENV\]/);
  assert.doesNotMatch(out, /invented-value-1/);
  const printed = ek("render");
  assert.match(printed, /^<!-- evidence-kit:v1 /);
  assert.equal(ek("render", "--out", "e.md"), "Wrote e.md (0 media file(s) referenced).\n");
  assert.equal(fs.readFileSync(path.join(repo, "e.md"), "utf8"), printed);
});
