# evidence-kit

Run `npm ci` once, then `npm test` before you finish a change. It runs what CI runs: the linter, the type check, and the tests.

Users install from `main`, so a merge reaches them at once, also without a release.

## Rules are checks

Each rule of this repository is a check, and each failure names its fix:

- `biome.json`: the lints and bans.
  - The kit imports only its own files and Node's own modules, because the plugin runs from a clone without `node_modules`. The packages in `devDependencies` are for the checks alone.
  - `lib/exec.mjs` alone starts programs. The launcher `bin/open-capture-mcp.mjs` is the one exception, because it hands its own stdin and stdout to a server.
  - No `console` outside of `tests/`: stdout belongs to the result, to a hook's JSON, or to the MCP protocol.
  - No import cycles.
- `tsconfig.json`: TypeScript checks the JavaScript, with null checks. `lib/types.d.ts` holds the shapes of `.evidence.json` and of the manifest. `noImplicitAny` is still off, so an untyped parameter passes, and so does a misspelled name in brackets, such as `values["min-chnage"]`. Give a type to each parameter that you touch.
- `tests/package.test.mjs`: `package.json` and `.claude-plugin/plugin.json` have one version, and an install from GitHub needs no package and runs no script.
- `tests/cli.test.mjs`: the commands, against a scratch repository and the fake `gh` of `tests/fixtures/gh-shim.mjs`. No hook blocks, and `set` never improves the result of a run.
- `tests/unit.test.mjs`: evidence-kit's own sentences follow its writing rules, `skills/prove-pr/references/writing.md`.

When a review corrects the same mistake twice, add a check instead of a line in this file. Take the first that fits: a type, a ban in `biome.json`, a lint, a test. Write its message for the next agent, and name the fix in it.

## What no check sees

- Text that a command printed can hold a secret. Pass it through `mask` of `lib/mask.mjs` before it goes into the manifest or a report.
- `templates/` is copied into the repositories of users. They keep their copy, so the CLI must still work with an old one.
- An old manifest or an old report can lack a new field, so a reader of one must accept that.
- When a command, an option, or a setting changes, change `README.md`, the `--help` text, and `skills/` in the same pull request.
- Renovate raises the commit of open-capture in `lib/opencapture.mjs`. Don't do it by hand.

## Pull requests and releases

A new version in `package.json` and `.claude-plugin/plugin.json` releases it when it reaches `main`, from `.github/workflows/release.yml`. No one tags by hand.

The maintainer gives an agent that works at their request this standing permission, for its own pull requests:

- Commit, push, and open the pull request without asking, when the work is ready and you know of no unresolved blocker.
- Merge it without asking, when each check passes, it has no conflict, and each review comment has an answer. Then go on with the next part of the task.
- Release without asking, on the same terms, also when the merge itself publishes.

Ask the maintainer first about new spending, a deletion of data, the disclosure of a security problem, or the direction of the product. A pull request of another person is theirs to decide. The pull requests of the maintenance bot and of Renovate are the maintainer's alone: never approve or merge one. What they say in a task wins over this section.
