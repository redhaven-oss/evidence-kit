// Which Playwright evidence-kit records with, and which one `ui install` installs a browser for.
// Uses fake Playwright packages in temporary directories, so nothing is downloaded.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { installPlaywright, loadPlaywright } from "../lib/ui.mjs";

const dirs = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

/** A repo dir; `repo` and `tools` say whether each has a fake Playwright and whether its browser exists. */
function fixture({ repo, tools }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ek-pw-"));
  dirs.push(root);
  const fake = (base, name, version, browser) => {
    const dir = path.join(base, "node_modules", ...name.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    const exe = path.join(dir, "chrome");
    if (browser) fs.writeFileSync(exe, "");
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version, main: "index.js", bin: { playwright: "cli.js" } }));
    fs.writeFileSync(path.join(dir, "index.js"), `module.exports = { chromium: { executablePath: () => ${JSON.stringify(exe)} } };\n`);
    fs.writeFileSync(
      path.join(dir, "cli.js"),
      `require("fs").writeFileSync(${JSON.stringify(path.join(root, "cli-call.json"))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n`,
    );
  };
  if (repo) fake(root, "@playwright/test", "1.65.1", repo.browser);
  if (tools) {
    const toolsDir = path.join(root, ".evidence", "tools");
    fs.mkdirSync(toolsDir, { recursive: true });
    fs.writeFileSync(path.join(toolsDir, "package.json"), "{}");
    fake(toolsDir, "playwright", "1.99.0", tools.browser);
  }
  return root;
}

test("the repo's Playwright is used when its browser is installed", async () => {
  const pw = await loadPlaywright(fixture({ repo: { browser: true }, tools: { browser: true } }));
  assert.equal(pw.from, "@playwright/test (repo)");
  assert.equal(pw.browser, true);
});

test("the tools copy is used when the repo's Playwright has no browser", async () => {
  const pw = await loadPlaywright(fixture({ repo: { browser: false }, tools: { browser: true } }));
  assert.equal(pw.from, "playwright (evidence-kit tools)");
  assert.equal(pw.browser, true);
});

test("with no browser anywhere, the repo's Playwright is chosen and reported as missing its browser", () => {
  // In a child process without NODE_PATH, so a global Playwright on this machine cannot answer.
  const root = fixture({ repo: { browser: false }, tools: null });
  const script = `import(${JSON.stringify(new URL("../lib/ui.mjs", import.meta.url).href)})
    .then((ui) => ui.loadPlaywright(${JSON.stringify(root)}))
    .then((pw) => console.log(JSON.stringify({ from: pw.from, browser: pw.browser })));`;
  const { NODE_PATH: _np, ...env } = process.env;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { from: "@playwright/test (repo)", browser: false });
});

test("a Playwright outside the repo counts only after the repo's and the tools copy", async () => {
  // The repo copy has its browser, so it wins even where a global Playwright exists.
  const pw = await loadPlaywright(fixture({ repo: { browser: true }, tools: null }));
  assert.equal(pw.from, "@playwright/test (repo)");
});

test("ui install installs the browser with the repo's own Playwright CLI", () => {
  const root = fixture({ repo: { browser: false }, tools: null });
  const logs = [];
  const res = installPlaywright(root, { withDeps: true, version: "1.2.3", log: (m) => logs.push(m) });
  assert.deepEqual(res, { mode: "repo", pkg: "@playwright/test", version: "1.65.1", dir: path.join(root, "node_modules", "@playwright", "test") });
  const call = JSON.parse(fs.readFileSync(path.join(root, "cli-call.json"), "utf8"));
  assert.deepEqual(call.args, ["install", "--with-deps", "chromium"]);
  assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(root));
  assert.ok(logs.some((l) => /ignoring --version 1\.2\.3/.test(l)), logs.join("\n"));
  assert.ok(!fs.existsSync(path.join(root, ".evidence", "tools")), "no separate copy is installed");
});
