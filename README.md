<img width="1734" height="907" alt="Evidence Kit Pull Request Report" src="https://github.com/user-attachments/assets/f7417690-36e5-45eb-aeee-e86bfb7f58f2" />

Every pull request gets evidence that the change works, posted on the PR where
reviewers already are, without anyone checking out the branch. It is built for
coding agents running unattended, so there is no human approval step: the agent
records the evidence, reviews it itself, and posts it.

| Change | Evidence on the PR |
|---|---|
| UI behavior | Inline demo video, recorded headless, with captions, cursor, zoom and redactions |
| Visual / layout | Screenshots per breakpoint, or a Before / After table |
| Performance | A/B benchmark table: base vs. this branch, same machine, interleaved runs, p-value |
| Bug fix | The new test failing on the base commit and passing on this branch |
| CLI / API / migration / build | The command, its masked output and exit code |
| Any code | The full test results: what passed, failed, needed a retry or was skipped, here and on the base |
| Docs only | "No evidence needed" with the reason |

All of it lands in one place on the PR, refreshed in place on every push: a
[pull request artifact](https://docs.github.com/rest/pulls/artifacts) named
"Evidence" (GitHub public preview), or one `## Evidence` comment when the repo
cannot take artifacts. The evidence is written for a reviewer who has not read the code: a plain
verdict first ("**2 claims are proven by a run.** The agent reviewed 1 claim."),
a table of claims with their results, and then one short section per claim
with the video or images and what they show. Commands, output and statistics are
collapsed under "Technical details". The report says "proven" only for a result
that a run gave. A video or screenshot that the agent judged for itself says
"Reviewed by the agent". The full test results follow the claims table, and a
report without them says that it covers only the claims. Claims and reasons follow writing rules based on ASD-STE100 Simplified Technical English
(`skills/prove-pr/references/writing.md`), and evidence-kit warns about text
that breaks them.

Evidence Kit helps the reviewer and never blocks a PR. An optional workflow sets
an `evidence` commit status, so a PR with missing or outdated evidence says so.

Videos and images are uploaded with `gh --attach` to GitHub's own attachment
storage, so they play inline and cost no git storage. UI recording and
rendering use [open-capture](https://github.com/Shubhamsaboo/awesome-llm-apps/tree/main/plugins/open-capture),
pinned to one commit and fetched on first use.

## Install

Pick one. Both set up the repository with the same files.

### With Claude Code

Run these inside Claude Code, in the repository:

```
/plugin marketplace add redhaven-oss/evidence-kit
/plugin install evidence-kit@evidence-kit
/evidence-kit:setup
```

If Claude Code asks you to run `/reload-plugins` after the install, do that
before the last command.

The plugin has the skills, the hooks, the open-capture MCP server and its own
copy of the CLI, which Claude runs for you. It does not add an `evidence-kit`
command to your terminal, and you do not need one. `/evidence-kit:setup` writes
the files below and fills in `.evidence.json` from what it finds in the
repository. Commit them, and Claude Code offers the plugin to everyone else who
opens the repository.

### With another agent, or without one

Install the CLI, then run it in the repository:

```bash
npm install -g github:redhaven-oss/evidence-kit
```

```bash
evidence-kit init --ci
```

Then edit `.evidence.json`: base branch, `setup` (e.g. `npm ci`), `test`
command, the results file that the test command writes (`test_results`), how to
start the app for UI evidence, and any named benchmarks.

### Requirements

Node 22+, git, GitHub CLI 2.99+ (for `--attach`), ffmpeg for video, and
Playwright with Chromium for UI capture. Recordings use the repo's own
Playwright when it has one; `evidence-kit ui install` installs the Chromium
that matches it (after the repo's dependencies are installed), or a separate
Playwright when the repo has none. `evidence-kit doctor` checks all of it. With
the plugin, ask Claude to run either one.

## Set up a repository

`/evidence-kit:setup` and `evidence-kit init --ci` do the same setup. Add
`--with-agent` to either for the workflow that records evidence in CI (see
[Running unattended](#running-unattended)).

This writes, without overwriting anything already there (`--force` does):

- `.evidence.json`, and `.evidence/` in `.gitignore`;
- `.claude/settings.json` with `extraKnownMarketplaces` and `enabledPlugins`,
  so Claude Code offers to install the plugin for everyone who opens the repo
  (merged into an existing file; an explicit `false` for the plugin is kept);
- the pull request evidence rule (`templates/CLAUDE.md.snippet`) in a marked
  section of `AGENTS.md`, so other agents follow it too. Claude Code reads
  `CLAUDE.md`: put `@AGENTS.md` in it, or paste the snippet there;
- `.github/workflows/evidence-gate.yml` (the CLI needs `--ci` for it); with
  `--with-agent`, `.github/workflows/evidence-agent.yml`.

Then:

1. Check `.evidence.json`, and commit it all to the default branch. The status
   check reads its settings from the default branch's `.evidence.json`.
2. Create the `no-evidence` label (`gh label create no-evidence`), for a PR
   that needs no evidence.

The `evidence` status tells the reviewer where the PR stands:

| Status | Meaning |
|---|---|
| Pending | No evidence is posted, or it is for an older commit |
| Failure | A claim was tested and failed. With `gate.fail_on_test_failures: true`, also when the test results have failures on this branch |
| Success | Current evidence is posted, or the PR needs none |

None of these stops a merge. A PR that never gets evidence stays pending, so a
tool that waits for every status to finish keeps waiting on it: use the
`no-evidence` label there. If your team wants to enforce evidence, that is a
GitHub setting: require the `evidence` status in a ruleset or branch protection.
Require the status, not the `evidence-gate / gate` job, which passes whenever it
could write the status. GitHub lists a status there only after it has reported
once.

A repo with `.evidence.json` is opted in: the plugin asks the agent to record
evidence before it opens a PR, and tells it what is missing right after. The
hooks block nothing.

## How the agent uses it

The `prove-pr` skill drives this. With the plugin, Claude runs these commands for
you; by hand, with the CLI installed, it looks like:

```bash
evidence-kit classify                       # what kind of evidence does this diff need?

evidence-kit ui record --flow .evidence/flows/filters.mjs --url http://localhost:3000/projects \
  --claim "Choosing Archived shows only archived projects" --files src/StatusFilter.tsx
evidence-kit set <id> --status PROVEN --reason "final frame shows only archived projects"

evidence-kit bench --claim "Export of 100k rows is ≥20% faster" \
  --cmd "node bench/export.mjs 100000" --expect lower --min-change 20 --runs 12

evidence-kit regress --claim "Empty CSV no longer crashes (#412)" --tests tests/empty-csv.test.ts

evidence-kit run --kind cli --claim "--format csv prints a header" --expect-output "^id,name" -- \
  ./bin/tool export --format csv --limit 3

evidence-kit run --kind test --claim "All the tests pass" --scope all -- npx playwright test
evidence-kit results --claim "An empty cart costs 0" --test "an empty cart costs 0"

gh pr create --fill
evidence-kit post
```

The last two lines before the PR need `test_results` in `.evidence.json`, or a file
imported with `evidence-kit results --file` (Playwright JSON or JUnit XML). See
[`references/results.md`](skills/prove-pr/references/results.md).

Run `evidence-kit --help` for every option. A UI flow is a small module:

```js
export default async function flow(page, h) {
  await h.redact("#account-email");
  h.caption("Pick Archived in the Status filter.");
  await page.getByLabel("Status").selectOption("archived");
  await h.highlight('[data-testid="results-count"]');
  await h.hold(1200);
}
```

## Running unattended

`templates/workflows/evidence-agent.yml` (installed by `init --with-agent`) is
an example job that runs Claude Code headless on each non-draft PR with this
plugin, records the evidence and posts it. For OpenAI Codex, run
`init --with-agent --agent codex`: it installs
`templates/workflows/evidence-agent-codex.yml`, the same job with Codex run by
OpenAI's [`codex-action`](https://github.com/openai/codex-action).

The Claude Code job uses the latest Opus model (Claude Code's `opus` alias),
and the Codex job uses `gpt-6.2-sol`. To use another model, set the
`EVIDENCE_AGENT_MODEL` repository variable (Settings → Secrets and variables →
Actions → Variables) to a model name the agent accepts.

Either job needs two secrets. The first one signs in the agent. For Codex, it
is `OPENAI_API_KEY`, billed at OpenAI API prices. For Claude Code, set one of
these:

- `CLAUDE_CODE_OAUTH_TOKEN` uses a Claude subscription (Pro, Max, Ultra, Team
  or Enterprise) in place of API billing. Make it with `claude setup-token` on
  your own computer. It lasts one year. Runs share the plan's usage limits with
  your own Claude Code use, so many PRs at once can use up a large part of the
  weekly limit. The token belongs to the person who made it, so for a shared or
  organization setup, use an API key.
- `ANTHROPIC_API_KEY` from the Claude Console. Runs are billed at API prices.

If both are set, the job uses the subscription token. It passes only one of
them to Claude Code, because in a headless run an API key wins over a
subscription token.

The second secret is for posting:

- `EVIDENCE_GH_TOKEN`, a personal access token used for posting. GitHub's
  attachment upload accepts OAuth logins and personal access tokens (classic
  or fine-grained) and rejects the Actions `GITHUB_TOKEN` and other GitHub App
  installation tokens. Ideally the token belongs to a dedicated bot account
  added to the repo as a collaborator with Write access. A fine-grained token
  needs Contents, Pull requests and Issues read/write on the repo. With a
  token that cannot attach, `post` still posts all text evidence and marks the
  media as not attached.

Adapt its commented "App dependencies and services" step for whatever the app
needs (its dependencies, a database, seed data), and `.evidence.json` → `app`
for how the agent starts the app itself. Keep the dependencies before the
Browser step, so the browser matches the repo's own Playwright. The job needs gh 2.99+ for `--attach` and upgrades gh if the
runner's copy is older.

The status check only needs the built-in `GITHUB_TOKEN`. It reads its settings
from the default branch's `.evidence.json`, so a PR cannot loosen its own check.

## Where the evidence goes

`post.target` in `.evidence.json` (or `post --target`) picks the place:

- `artifact` (the default): a pull request artifact named "Evidence"
  (`post.artifact_name`), tied to the PR's head commit. Each post replaces it.
  Videos and images are uploaded the same way `gh --attach` uploads them, and
  linked from the artifact. If GitHub refuses the artifact (the repo does not
  have the feature, the token may not write artifacts, or the API changed in
  the preview), `post` warns and posts a comment instead, with the media it
  already uploaded. After an artifact, `post` deletes your older evidence
  comments.
- `comment`: one `## Evidence` comment, with media attached by `gh --attach`.
- `body`: a section of the PR description.

A comment triggers the `evidence-gate` workflow. An artifact triggers nothing, so
`post` runs the check itself and sets the `evidence` status, with the base
branch's settings. That needs a token that may write commit statuses
(for a fine-grained token, "Commit statuses: write"). The agent workflow also
runs the check at its end with its own token. You can run it by hand
from the Actions tab: evidence-gate → Run workflow, with the PR number.

## Export one file

```bash
evidence-kit render --html evidence.html
```

This writes the report as one HTML file, for an archive or for a person without
access to the PR. Videos and images are in the file, so it opens offline and
loads nothing from a network. It has every test in the results, without the size
limit of a comment, and secrets are masked as in the report. evidence-kit does
not publish the file.

## What it will not do

- Fake a result. Benchmarks, regression checks and transcripts get their status
  from the run. The agent can lower that status, and the report then says so, but
  `set` refuses to improve it. Videos and screenshots stay NOT-EVIDENCED until the
  agent has looked at them and marked them, and the report never calls them proven.
- Commit media. Recordings live in `.evidence/` (gitignored) until posted.
- Start your app. The agent starts it from `.evidence.json` → `app`; if the app
  cannot run in that environment, UI claims are reported as NOT-EVIDENCED.

## Layout

```
.claude-plugin/   plugin and marketplace manifests
.mcp.json         open-capture MCP server (pinned checkout)
bin/              evidence-kit CLI, open-capture MCP launcher
lib/              capture, benchmark, regression, test results, rendering, HTML export, posting, status check
hooks/            session note, reminders after opening a PR or pushing
skills/prove-pr/  the agent workflow and per-kind references
skills/setup/     /evidence-kit:setup, the repository setup in Claude Code
templates/        .evidence.json, agent rule snippet, flow example, workflows
tests/            node --test suites
```

To work on evidence-kit, run `npm ci`, then `npm test`: the linter, the type check and the
tests. `AGENTS.md` has the rules.

## License

MIT
