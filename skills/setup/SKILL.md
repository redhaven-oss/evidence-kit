---
name: setup
description: Set up evidence-kit in this repository (config, plugin settings, agent rule, status workflow).
argument-hint: "[--with-agent] [--agent claude|codex]"
disable-model-invocation: true
---

# Set up evidence-kit in this repository

The person installed the plugin, so they may not have `evidence-kit` in their
own terminal. Run every command yourself, and do not tell them to run
`evidence-kit`.

1. Run `node "${CLAUDE_PLUGIN_ROOT}/bin/evidence.mjs" init --ci $ARGUMENTS`.
   It keeps files that already exist.
2. If it wrote `.evidence.json`, that file holds examples. Make it fit this
   repository. Read the package manifest, lockfile, CI config and README, then
   set:
   - `base`: the default branch;
   - `setup`: the command that installs dependencies;
   - `test`: the command that runs the test files put in place of `{files}`;
   - `test_results`: the Playwright JSON or JUnit XML file that this command
     writes, or `null` when it writes none (see
     `${CLAUDE_PLUGIN_ROOT}/skills/prove-pr/references/results.md`);
   - `app`: how to start the app and its URL. Remove `app` when there is no web
     UI, and `credentials_file` when that file does not exist;
   - `benchmarks`: real ones the repository already has, else `[]`.

   Do not guess. If the repository does not show a value, ask, or say it is
   still open. If `.evidence.json` was already there, leave it alone.
3. If the repository has a `CLAUDE.md` that does not include `AGENTS.md`, add a
   line `@AGENTS.md` to it, so Claude Code reads the evidence rule.
4. Run `node "${CLAUDE_PLUGIN_ROOT}/bin/evidence.mjs" doctor`.
5. Report in a few lines: the files you changed, the values you chose, what
   `doctor` says is missing, and any secrets the output of step 1 names. Then
   offer to create the `no-evidence` label (`gh label create no-evidence`) and
   to commit. Do neither without a yes. The setup takes effect once it is on
   the default branch.
