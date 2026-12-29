// End-to-end tests of the CLI against a scratch git repository and a fake gh.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(KIT, "bin", "evidence.mjs");
let repo;
let binDir;
let stateFile;

function sh(cmd, cwd = repo) {
  return execFileSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });
}

function ek(args, env = {}, cwd = repo) {
  // Without this, `node --test` run by evidence-kit would report to this test
  // runner instead of exiting with its own status. The GITHUB_* values would
  // point the CLI at the real repository when the tests run in Actions.
  const { NODE_TEST_CONTEXT, GITHUB_REPOSITORY, GITHUB_EVENT_PATH, ...base } = process.env;
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...base, PATH: `${binDir}:${process.env.PATH}`, GH_SHIM_STATE: stateFile, GH_TOKEN: "ghp_fake", ...env },
  });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

function state() {
  return JSON.parse(fs.readFileSync(stateFile, "utf8"));
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "ek-repo-"));
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ek-bin-"));
  stateFile = path.join(binDir, "state.json");
  fs.writeFileSync(path.join(binDir, "gh"), `#!/usr/bin/env bash\nexec node ${JSON.stringify(path.join(KIT, "tests", "fixtures", "gh-shim.mjs"))} "$@"\n`);
  fs.chmodSync(path.join(binDir, "gh"), 0o755);
  sh(`git init -q -b main && git config user.email t@t && git config user.name t
      mkdir -p src tests
      printf 'export const add = (a, b) => a - b;\\n' > src/add.mjs
      printf '{"base":"main","test":"node --test {files}"}' > .evidence.json
      git add -A && git commit -qm init
      git checkout -qb fix
      printf 'export const add = (a, b) => a + b;\\n' > src/add.mjs
      printf 'import {test} from "node:test"; import assert from "node:assert"; import {add} from "../src/add.mjs";\\ntest("adds", () => assert.equal(add(2, 3), 5));\\n' > tests/add.test.mjs
      git add -A && git commit -qm "fix: add adds"`);
  const head = sh("git rev-parse HEAD").trim();
  fs.writeFileSync(stateFile, JSON.stringify({ calls: [], uploads: 0, nextId: 100, comments: [], statuses: [], pr: { number: 1, head, labels: [], body: "PR description" } }));
});

after(() => {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(binDir, { recursive: true, force: true });
});

test("classify, regress, run, and render", () => {
  const c = ek(["classify", "--json"]);
  assert.equal(c.code, 0, c.err);
  assert.ok(JSON.parse(c.out).suggestions.some((s) => s.kind === "regression"));

  const r = ek(["regress", "--claim", "add() adds", "--tests", "tests/add.test.mjs", "--files", "src/add.mjs"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^PROVEN/);

  const t = ek(["run", "--kind", "cli", "--claim", "prints 5", "--expect-output", "^5$", "--", "node", "-e", "import('./src/add.mjs').then(m => console.log(m.add(2, 3)))"]);
  assert.equal(t.code, 0, t.err);
  assert.match(t.out, /^PROVEN/);

  assert.equal(sh("git worktree list | wc -l").trim(), "1", "worktrees are cleaned up");
});

test("post uploads media, rewrites references and replaces the old comment", () => {
  const png = path.join(repo, "shot.png");
  fs.writeFileSync(png, Buffer.from("89504e470d0a1a0a", "hex"));
  const m = ek(["media", "--kind", "screenshots", "--file", png, "--claim", "Looks right", "--status", "PROVEN", "--reason", "seen"]);
  assert.equal(m.code, 0, m.err);

  const p1 = ek(["post"]);
  assert.equal(p1.code, 0, p1.err);
  let s = state();
  assert.equal(s.comments.length, 1);
  assert.match(s.comments[0].body, /!\[Looks right\]\(https:\/\/github\.com\/user-attachments\/assets\//);
  assert.doesNotMatch(s.comments[0].body, /\]\(\.\//);

  // Second post: gh appends instead of rewriting; the comment is healed and the old one deleted.
  const p2 = ek(["post"], { GH_SHIM_MODE: "append" });
  assert.equal(p2.code, 0, p2.err);
  s = state();
  assert.equal(s.comments.length, 1, "old evidence comment was deleted");
  assert.equal(s.comments[0].id, 102);
  assert.doesNotMatch(s.comments[0].body, /\]\(\.\//);
  assert.match(s.comments[0].body, /^<!-- evidence-kit:v1 head=[0-9a-f]{40} statuses=PROVEN,PROVEN,PROVEN -->/);
});

test("post without attach support still posts text and notes the media", () => {
  const p = ek(["post"], { GH_TOKEN: "ghs_installation_token" });
  assert.equal(p.code, 0, p.err);
  assert.match(p.err, /installation token/);
  const s = state();
  assert.match(s.comments.at(-1).body, /not attached/);
});

test("post to the PR body keeps the rest of the description", () => {
  const p = ek(["post", "--target", "body"]);
  assert.equal(p.code, 0, p.err);
  const s = state();
  assert.match(s.pr.body, /^PR description\n\n<!-- evidence-kit:start -->/);
  // "$'" in a report is text, not a pattern for the replacement.
  ek(["set", "cli-prints-5", "--notes", "The price is $' and $& here."]);
  const again = ek(["post", "--target", "body"]);
  assert.match(state().pr.body, /The price is \$' and \$& here\./);
  assert.equal(again.code, 0, again.err);
  assert.equal(state().pr.body.split("evidence-kit:start").length - 1, 1, "section replaced, not duplicated");
});

test("check passes for current evidence and sets a commit status", () => {
  const ok = ek(["check", "--pr", "1", "--repo", "o/r", "--set-status"]);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.match(ok.out, /^PASS/);
  assert.equal(state().statuses.at(-1).state, "success");
  assert.equal(state().statuses.at(-1).context, "evidence");
});

test("check fails when the PR head moved on", () => {
  const s = state();
  s.pr.head = "f".repeat(40);
  s.pr.body = "no marker";
  fs.writeFileSync(stateFile, JSON.stringify(s));
  const bad = ek(["check", "--pr", "1", "--repo", "o/r"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /^PENDING: The evidence is for an older commit/);
});

test("check --set-status exits 0 on stale evidence and records a pending status", () => {
  // Continues from the previous test: the PR head no longer matches the evidence.
  const before = state().statuses.length;
  const res = ek(["check", "--pr", "1", "--repo", "o/r", "--set-status"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, /^PENDING: The evidence is for an older commit/);
  const s = state();
  assert.equal(s.statuses.length, before + 1);
  assert.equal(s.statuses.at(-1).state, "pending");
  assert.equal(s.statuses.at(-1).context, "evidence");
});

test("check --set-status exits 1 when the status cannot be written", () => {
  const res = ek(["check", "--pr", "1", "--repo", "o/r", "--set-status"], { GH_SHIM_STATUS_FAIL: "1" });
  assert.equal(res.code, 1);
  assert.match(res.err, /could not set commit status/);
});

test("writing warnings never block, and several --reason flags become numbered steps", () => {
  const wordy = "Running the command prints the sum of two and three, which is five, and it also exits cleanly; nothing else is printed at all.";
  const r = ek(["run", "--kind", "cli", "--id", "wordy", "--claim", wordy, "--", "node", "-e", "console.log(5)"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /writing \[wordy\] claim: The claim joins facts with a semicolon/);
  assert.match(r.err, /references\/writing\.md/);

  const s = ek(["set", "wordy", "--claim", "The command prints 5.", "--reason", "The command prints 5.", "--reason", "It prints nothing else."]);
  assert.equal(s.code, 0, s.err);
  assert.doesNotMatch(s.err, /writing \[/);
  const md = ek(["render"]).out;
  assert.match(md, /### \d+\. The command prints 5\n\n\*\*What it shows\*\*\n\n1\. The command prints 5\.\n2\. It prints nothing else\./);
});

const entryOf = (id) => JSON.parse(ek(["status", "--json"]).out).entries.find((e) => e.id === id);
const manifestFile = () => fs.globSync(path.join(repo, ".evidence", "branches", "*", "manifest.json"))[0];

test("each command records who gave the status, whatever the kind", () => {
  ek(["run", "--id", "by-run", "--claim", "The command prints 5.", "--", "echo", "5"]);
  assert.deepEqual([entryOf("by-run").source, entryOf("by-run").run_status], ["run", "PROVEN"]);
  // `--expect-exit any` checks something only together with `--expect-output`.
  const statusOf = (...args) => {
    ek(["run", "--id", "any", "--claim", "The command ends.", "--expect-exit", "any", ...args]);
    return entryOf("any").status;
  };
  assert.equal(statusOf("--expect-output", "^5$", "--", "echo", "5"), "PROVEN");
  assert.equal(statusOf("--expect-output", "^6$", "--", "echo", "5"), "FAILED");
  assert.equal(statusOf("--", "echo", "5"), "NOT-EVIDENCED");
  assert.equal(JSON.parse(ek(["status", "--json"]).out).entries.find((e) => e.kind === "regression").source, "run");
  const b = ek(["bench", "--id", "by-bench", "--claim", "The command is fast.", "--cmd", "true", "--runs", "2", "--warmup", "0"]);
  assert.equal(b.code, 0, b.err);
  assert.deepEqual([entryOf("by-bench").source, entryOf("by-bench").run_status], ["run", "MEASURED"]);
  // A screenshot of a test run is still only what the agent saw.
  const m = ek(["media", "--id", "by-agent", "--kind", "test", "--status", "PROVEN", "--file", path.join(repo, "shot.png"), "--claim", "The tests pass."]);
  assert.equal(m.code, 0, m.err);
  assert.equal(entryOf("by-agent").source, "agent");
  const md = ek(["render"]).out;
  assert.match(md, /\| The tests pass\. \| 👁️ Reviewed by the agent · test run \|/);
  assert.doesNotMatch(md, /exit code undefined/);
  for (const id of ["by-run", "by-bench", "by-agent"]) ek(["remove", id]);
});

test("set can lower a measured result and undo that, but never improve it", () => {
  const ALL = ["PROVEN", "MEASURED", "NOT-EVIDENCED", "FAILED", "SKIPPED"];
  const allowed = {
    PROVEN: ["PROVEN", "NOT-EVIDENCED", "FAILED"],
    MEASURED: ["MEASURED", "NOT-EVIDENCED", "FAILED"],
    "NOT-EVIDENCED": ["NOT-EVIDENCED", "FAILED"],
    FAILED: ["FAILED"],
  };
  ek(["run", "--id", "ladder", "--claim", "The command prints 5.", "--", "echo", "5"]);
  const file = manifestFile();
  const given = (patch) => {
    const m = JSON.parse(fs.readFileSync(file, "utf8"));
    Object.assign(m.entries.find((e) => e.id === "ladder"), patch);
    fs.writeFileSync(file, JSON.stringify(m));
  };
  for (const [runStatus, choices] of Object.entries(allowed)) {
    given({ status: runStatus, run_status: runStatus });
    for (const st of ALL) {
      const before = entryOf("ladder").status;
      const r = ek(["set", "ladder", "--status", st]);
      if (choices.includes(st)) {
        assert.equal(r.code, 0, `${runStatus} -> ${st}: ${r.err}`);
        assert.equal(entryOf("ladder").status, st);
      } else {
        assert.equal(r.code, 1, `${runStatus} -> ${st}`);
        assert.match(r.err, /run the check again/);
        assert.equal(entryOf("ladder").status, before, "nothing was saved");
      }
    }
    // From the lowest result, back to what the run gave.
    assert.equal(ek(["set", "ladder", "--status", "FAILED"]).code, 0);
    assert.equal(ek(["set", "ladder", "--status", runStatus]).code, 0, `undo to ${runStatus}`);
  }
  // Agent-reviewed entries, and entries from before 0.5.0, keep the old behavior.
  for (const patch of [{ source: "agent", run_status: undefined }, { source: undefined, run_status: undefined }]) {
    given({ ...patch, status: "FAILED" });
    for (const st of ALL) assert.equal(ek(["set", "ladder", "--status", st]).code, 0, st);
    assert.equal(ek(["set", "ladder", "--status", "GREAT"]).code, 1);
  }
  ek(["remove", "ladder"]);
});

test("set --claim on a measured entry keeps the claim that the check ran for", () => {
  ek(["run", "--id", "claim", "--claim", "First claim.", "--", "echo", "5"]);
  ek(["set", "claim", "--claim", "Second claim."]);
  ek(["set", "claim", "--claim", "Third claim."]);
  assert.match(ek(["render"]).out, /### \d+\. Third claim\n[\s\S]*The claim when the check ran: First claim\./);
  ek(["remove", "claim"]);
});

test("none clears other entries", () => {
  const n = ek(["none", "--reason", "Docs only"]);
  assert.equal(n.code, 0, n.err);
  const st = JSON.parse(ek(["status", "--json"]).out);
  assert.equal(st.entries.length, 1);
  assert.equal(st.entries[0].kind, "none");
});

test("no hook blocks; after gh pr create the agent hears what is missing", () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(KIT, "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(hooks).sort(), ["PostToolUse", "SessionStart"]);
  const afterCreate = () => {
    const input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "gh pr create --fill" }, cwd: repo });
    const res = spawnSync(process.execPath, [path.join(KIT, "hooks", "post-tool.mjs")], { input, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
  };
  ek(["clean"]);
  assert.match(afterCreate(), /this branch has no evidence/);
  ek(["none", "--reason", "Docs only"]);
  assert.match(afterCreate(), /Publish its evidence now/);
  const [manifest] = fs.globSync(path.join(repo, ".evidence", "branches", "*", "manifest.json"));
  const saved = fs.readFileSync(manifest, "utf8");
  const edit = (patch) => {
    const m = JSON.parse(saved);
    Object.assign(m.entries[0], patch);
    fs.writeFileSync(manifest, JSON.stringify(m));
  };
  edit({ head: "f".repeat(40) });
  assert.match(afterCreate(), /later commits changed what/);
  edit({ kind: "video", status: "NOT-EVIDENCED", reason: "not reviewed yet" });
  assert.match(afterCreate(), /nobody has reviewed/);
  fs.writeFileSync(manifest, saved);
});

test("init merges .claude/settings.json, adds the AGENTS.md rule, and copies workflows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ek-init-"));
  try {
    sh(`git init -q -b main
        mkdir -p .claude
        printf '{"permissions":{"allow":["Bash(npm test)"]},"enabledPlugins":{"other@x":true}}' > .claude/settings.json
        printf '# Agents\\n\\nUse pnpm.\\n' > AGENTS.md`, dir);
    const r = ek(["init", "--ci", "--with-agent"], {}, dir);
    assert.equal(r.code, 0, r.err);

    const settings = JSON.parse(fs.readFileSync(path.join(dir, ".claude", "settings.json"), "utf8"));
    assert.deepEqual(settings.permissions, { allow: ["Bash(npm test)"] }, "existing keys kept");
    assert.equal(settings.enabledPlugins["other@x"], true);
    assert.equal(settings.enabledPlugins["evidence-kit@evidence-kit"], true);
    assert.deepEqual(settings.extraKnownMarketplaces["evidence-kit"], { source: { source: "github", repo: "redhaven-oss/evidence-kit" } });

    const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.match(agents, /^# Agents\n\nUse pnpm\.\n\n<!-- evidence-kit:rule:start -->\n## Pull request evidence/);
    assert.match(agents, /<!-- evidence-kit:rule:end -->\n$/);
    for (const wf of ["evidence-gate.yml", "evidence-agent.yml"]) assert.ok(fs.existsSync(path.join(dir, ".github", "workflows", wf)), wf);
    assert.ok(fs.existsSync(path.join(dir, ".evidence.json")));

    // Idempotent: a second run changes nothing.
    const snapshot = sh("cat .claude/settings.json AGENTS.md .gitignore", dir);
    const again = ek(["init", "--ci", "--with-agent"], {}, dir);
    assert.equal(again.code, 0, again.err);
    assert.equal(sh("cat .claude/settings.json AGENTS.md .gitignore", dir), snapshot);

    // An explicit opt-out is respected unless --force.
    settings.enabledPlugins["evidence-kit@evidence-kit"] = false;
    fs.writeFileSync(path.join(dir, ".claude", "settings.json"), JSON.stringify(settings));
    const off = ek(["init"], {}, dir);
    assert.match(off.out, /disables evidence-kit@evidence-kit/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, ".claude", "settings.json"), "utf8")).enabledPlugins["evidence-kit@evidence-kit"], false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the Claude agent workflow runs the latest Opus unless EVIDENCE_AGENT_MODEL is set", () => {
  const yml = fs.readFileSync(path.join(KIT, "templates", "workflows", "evidence-agent.yml"), "utf8");
  assert.match(yml, /^ {10}EVIDENCE_AGENT_MODEL: \$\{\{ vars\.EVIDENCE_AGENT_MODEL \|\| 'opus' \}\}$/m);
  assert.match(yml, /^ {12}--model "\$EVIDENCE_AGENT_MODEL" \\$/m);
});

test("init --agent codex installs the Codex agent workflow", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ek-init-"));
  try {
    sh("git init -q -b main", dir);
    const r = ek(["init", "--with-agent", "--agent", "codex"], {}, dir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /needs the EVIDENCE_GH_TOKEN secret, plus OPENAI_API_KEY;/);
    const wf = fs.readFileSync(path.join(dir, ".github", "workflows", "evidence-agent.yml"), "utf8");
    assert.match(wf, /uses: openai\/codex-action@v1/);
    assert.match(wf, /^ {10}model: \$\{\{ vars\.EVIDENCE_AGENT_MODEL \|\| 'gpt-6\.2-sol' \}\}$/m);
    assert.match(wf, /\$\{\{ runner\.temp \}\}\/evidence-kit\/skills\/prove-pr\/SKILL\.md/);
    assert.doesNotMatch(wf, /claude -p|ANTHROPIC_API_KEY|claude-code/);
    const bad = ek(["init", "--with-agent", "--agent", "gpt"], {}, dir);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /--agent must be claude or codex/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("init leaves an unparseable .claude/settings.json alone and creates AGENTS.md", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ek-init-"));
  try {
    sh(`git init -q -b main && mkdir -p .claude && printf '{ not json' > .claude/settings.json`, dir);
    const r = ek(["init"], {}, dir);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /left \.claude\/settings\.json alone/);
    assert.equal(fs.readFileSync(path.join(dir, ".claude", "settings.json"), "utf8"), "{ not json");
    assert.match(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), /evidence-kit:rule:start[\s\S]*prove-pr/);
    assert.ok(!fs.existsSync(path.join(dir, ".github")), "no workflows without --ci/--with-agent");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- pull request artifacts -------------------------------------------------------------------

function resetPr() {
  const s = state();
  Object.assign(s, { comments: [], artifacts: [], uploaded: [] });
  s.pr.head = sh("git rev-parse HEAD").trim();
  s.pr.body = "PR description";
  fs.writeFileSync(stateFile, JSON.stringify(s));
}

const lastCall = (pred) => state().calls.filter(pred).at(-1);

test("post writes a pull request artifact, with uploaded media, and updates the evidence status itself", () => {
  resetPr();
  const png = path.join(repo, "art.png");
  fs.writeFileSync(png, Buffer.from("89504e470d0a1a0a", "hex"));
  const m = ek(["media", "--kind", "screenshots", "--id", "art", "--file", png, "--claim", "The page looks right.", "--status", "PROVEN", "--reason", "I looked at it."]);
  assert.equal(m.code, 0, m.err);
  // An old evidence comment from the same poster goes away once the artifact is written.
  assert.equal(ek(["post", "--target", "comment"]).code, 0);
  assert.equal(state().comments.length, 1);

  const p = ek(["post"], { GH_SHIM_ARTIFACTS: "on" });
  assert.equal(p.code, 0, p.err);
  assert.match(p.out, /as the "Evidence" artifact/);
  assert.match(p.out, /Evidence status: success\./);
  let s = state();
  assert.equal(s.artifacts.length, 1);
  assert.equal(s.artifacts[0].name, "Evidence");
  assert.equal(s.artifacts[0].commit_oid, s.pr.head);
  assert.match(s.artifacts[0].body, /^<!-- evidence-kit:v1 head=/);
  assert.match(s.artifacts[0].body, /!\[[^\]]*\]\(https:\/\/github\.com\/user-attachments\/assets\//);
  assert.doesNotMatch(s.artifacts[0].body, /\]\(\.\//);
  assert.ok(s.uploaded.some((n) => n.endsWith("art.png")));
  assert.equal(s.comments.length, 0, "the old evidence comment was deleted");
  assert.equal(s.statuses.at(-1).state, "success");

  // A second post replaces the artifact; it does not add one.
  assert.equal(ek(["post"], { GH_SHIM_ARTIFACTS: "on" }).code, 0);
  s = state();
  assert.equal(s.artifacts.length, 1);

  // The gate reads the artifact.
  const c = ek(["check", "--pr", "1", "--repo", "o/r"], { GH_SHIM_ARTIFACTS: "on" });
  assert.equal(c.code, 0, c.out + c.err);
  assert.match(c.out, /^PASS/);
});

test("post falls back to a comment when the repo has no pull request artifacts", () => {
  resetPr();
  const p = ek(["post"]); // the shim answers 404 for artifacts by default
  assert.equal(p.code, 0, p.err);
  assert.match(p.err, /could not write a pull request artifact \(Not Found \(HTTP 404\)\)\. Posting a comment instead\./);
  assert.match(p.out, /as a comment/);
  const s = state();
  assert.equal(s.comments.length, 1);
  assert.match(s.comments[0].body, /user-attachments\/assets\//);
  assert.ok(!lastCall((c) => c[0] === "pr" && c[1] === "comment").includes("--attach"), "the files uploaded for the artifact are reused");
  assert.equal(s.uploaded.length, 1, "each file is uploaded once");
});

test("post still writes the artifact when a media upload fails", () => {
  resetPr();
  const p = ek(["post"], { GH_SHIM_ARTIFACTS: "on", GH_SHIM_UPLOAD: "fail" });
  assert.equal(p.code, 0, p.err);
  assert.match(p.err, /1 media file\(s\) could not be uploaded \(.*HTTP 415\)\. The artifact says so in their place\./);
  const s = state();
  assert.equal(s.artifacts.length, 1);
  assert.equal(s.comments.length, 0, "no comment: it would upload through the same endpoint");
  assert.match(s.artifacts[0].body, /_\(not attached\)_/);
  assert.match(s.artifacts[0].body, /were not attached: the upload failed \(HTTP 415\)/);
  assert.doesNotMatch(s.artifacts[0].body, /\]\(\.\//, "no broken ./ links");
});

test("post keeps the uploaded media when GitHub refuses the artifact itself", () => {
  resetPr();
  const p = ek(["post"], { GH_SHIM_ARTIFACTS: "on", GH_SHIM_ARTIFACT_PUT: "422" });
  assert.equal(p.code, 0, p.err);
  assert.match(p.err, /HTTP 422\)\)\. Posting a comment instead/);
  const s = state();
  assert.equal(s.artifacts.length, 0);
  assert.equal(s.comments.length, 1);
  assert.match(s.comments[0].body, /!\[[^\]]*\]\(https:\/\/github\.com\/user-attachments\/assets\//);
  assert.ok(!lastCall((c) => c[0] === "pr" && c[1] === "comment").includes("--attach"), "files are not uploaded twice");
});

test("post writes the artifact without a commit when GitHub does not know the commit", () => {
  resetPr();
  const p = ek(["post"], { GH_SHIM_ARTIFACTS: "on", GH_SHIM_ARTIFACT_PUT: "422-commit" });
  assert.equal(p.code, 0, p.err);
  const s = state();
  assert.equal(s.artifacts.length, 1);
  assert.equal(s.artifacts[0].commit_oid, null);
  assert.equal(s.comments.length, 0);
});

test("check takes the PR number from a workflow_dispatch input", () => {
  const event = path.join(binDir, "event.json");
  fs.writeFileSync(event, JSON.stringify({ inputs: { pr: "1" } }));
  const c = ek(["check"], { GH_SHIM_ARTIFACTS: "on", GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "o/r" });
  assert.equal(c.code, 0, c.out + c.err);
  assert.match(c.out, /^PASS/);
});

test("post --target rejects an unknown target", () => {
  const p = ek(["post", "--target", "artifacts"]);
  assert.equal(p.code, 1);
  assert.match(p.err, /--target must be artifact, comment or body/);
});

test("the agent workflow passes Claude Code exactly one credential", () => {
  const yml = fs.readFileSync(path.join(KIT, "templates", "workflows", "evidence-agent.yml"), "utf8");
  const step = yml.slice(yml.indexOf("- name: Record and post evidence"));
  const lines = step.slice(step.indexOf("run: |") + "run: |".length).split("\n").slice(1);
  const script = lines.slice(0, lines.findIndex((l) => l.includes("git config"))).map((l) => l.replace(/^ {10}/, "")).join("\n");
  assert.match(script, /unset EVIDENCE_ANTHROPIC_API_KEY/);
  const run = (secrets) => {
    const env = { PATH: process.env.PATH, ANTHROPIC_AUTH_TOKEN: "stray-auth", ...secrets };
    const r = spawnSync("bash", ["-e", "-c", `${script}\nenv | grep -E '^(ANTHROPIC|CLAUDE_CODE|EVIDENCE_ANTHROPIC)' | sort`], { env, encoding: "utf8" });
    return { code: r.status, out: r.stdout.trim().split("\n").filter((l) => /=/.test(l)), all: r.stdout + r.stderr };
  };
  const oauth = { CLAUDE_CODE_OAUTH_TOKEN: "oauth-1", EVIDENCE_ANTHROPIC_API_KEY: "" };
  const key = { CLAUDE_CODE_OAUTH_TOKEN: "", EVIDENCE_ANTHROPIC_API_KEY: "key-1" };
  assert.deepEqual(run(oauth).out, ["CLAUDE_CODE_OAUTH_TOKEN=oauth-1"]);
  assert.deepEqual(run({ ...oauth, EVIDENCE_ANTHROPIC_API_KEY: "key-1" }).out, ["CLAUDE_CODE_OAUTH_TOKEN=oauth-1"], "the subscription token wins");
  assert.deepEqual(run(key).out, ["ANTHROPIC_API_KEY=key-1", "ANTHROPIC_AUTH_TOKEN=stray-auth"]);
  const none = run({ CLAUDE_CODE_OAUTH_TOKEN: "", EVIDENCE_ANTHROPIC_API_KEY: "" });
  assert.notEqual(none.code, 0);
  assert.match(none.all, /::error::Add the CLAUDE_CODE_OAUTH_TOKEN or the ANTHROPIC_API_KEY secret/);
});
