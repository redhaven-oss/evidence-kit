// Users run evidence-kit straight from a clone or `npm install -g github:…`, so it must work without an install step.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const read = (file) => JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const pkg = read("package.json");

test("the npm package and the plugin have one version", () => {
  const plugin = read(".claude-plugin/plugin.json").version;
  assert.equal(plugin, pkg.version, `package.json has ${pkg.version} and .claude-plugin/plugin.json has ${plugin}. Set both to the new version.`);
});

test("users need no packages", () => {
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies"])
    assert.equal(pkg[key], undefined, `The Claude Code plugin runs without node_modules, so remove "${key}" from package.json and use Node's own modules.`);
});

test("an install from GitHub runs nothing", () => {
  for (const script of ["preinstall", "install", "postinstall", "prepare", "prepack", "build"])
    assert.equal(pkg.scripts[script], undefined, `npm runs "${script}", or installs the devDependencies for it, when a user installs from GitHub. Rename the script.`);
});
