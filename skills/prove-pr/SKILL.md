---
name: prove-pr
description: >-
  Record and post review-ready evidence on a pull request, unattended: a demo
  video or screenshots for UI changes, an A/B benchmark for performance work, a
  fail-on-base/pass-here test for bug fixes, and transcripts for CLI, API,
  migration and build changes. Use before opening or updating any PR, after
  pushing new commits to an open PR, or when asked to prove, verify, demo or
  attach evidence for a change.
---

# Prove a pull request

Reviewers should be able to see that a change works without checking out the
branch. Your job is to produce that evidence, check it yourself, and post it on
the PR in one place: the "Evidence" pull request artifact, or one `## Evidence`
comment. No human approves the artifacts, so you
are the reviewer of your own evidence: be strict.

The CLI is `evidence-kit` (the session-start note gives its full path; use
that if `evidence-kit` is not on PATH). Every recording command adds one entry
to `.evidence/` (gitignored) for the current branch. `evidence-kit post`
renders all entries and posts them.

## 0. Preconditions

- Commit your work first. Every command compares committed HEAD against the
  merge-base with the base branch, and runs the base side in a separate git
  worktree. Uncommitted changes are invisible to it.
- Make sure the base branch is fetched: `git fetch origin <base>`.
- `evidence-kit doctor` lists what is installed. Video needs ffmpeg and
  Playwright with its Chromium. Install the repo's dependencies first, then run
  `evidence-kit ui install` (add `--with-deps` on a fresh Linux CI runner): it
  installs the Chromium that matches the repo's own Playwright, or a separate
  Playwright when the repo has none. Posting media needs gh 2.99+ logged in with a personal token, not
  the Actions `GITHUB_TOKEN` (see `references/posting.md`).
- Read `.evidence.json` if it exists: base branch, setup and test commands,
  how to start the app, configured benchmarks.

## 1. Decide what to prove

Run `evidence-kit classify`. It reads the diff and commit messages and suggests
kinds of evidence. Treat it as a starting point, then write **1 to 5 claims**.
A claim is one sentence a stranger could check, naming the input and the
observable result. It states one fact in 20 words or fewer, in plain words.
Everything you write for the evidence (claims, reasons, notes) follows
`references/writing.md`: read it before you write the first claim.

- Good: Choosing "Archived" in the "Status" filter shows only archived projects.
- Good: Exporting 100,000 rows is at least 30% faster than on main.
- Good: An empty CSV file no longer stops the importer (issue #412).
- Bad: Filters work. / It's faster. / No regressions.
- Bad: Delete hides the task; Undo restores it, and a timeout deletes it.
  (three facts: record three claims, or one claim and three steps)

Pick the evidence that proves each claim most directly:

| Change | Evidence | Command | Reference |
|---|---|---|---|
| UI behavior or flow | Headless demo video | `evidence-kit ui record` | `references/ui.md` |
| Visual / layout / responsive | Screenshots, before/after or per width | `evidence-kit ui shots` | `references/ui.md` |
| Performance | A/B benchmark, base vs. this branch | `evidence-kit bench` | `references/benchmark.md` |
| Refactor of hot code | A/B benchmark with `--expect same` | `evidence-kit bench` | `references/benchmark.md` |
| Bug fix | New test fails on base, passes here | `evidence-kit regress` | `references/regression.md` |
| CLI behavior | Command, output, exit code | `evidence-kit run --kind cli` | `references/transcripts.md` |
| API behavior | Request and response | `evidence-kit run --kind api` | `references/transcripts.md` |
| Migration | Up/down output, schema diff | `evidence-kit run --kind migration` | `references/transcripts.md` |
| Dependencies / build | Build and tests pass, size diff | `evidence-kit run --kind build` | `references/transcripts.md` |
| Behavior that a named test already shows | That test in the full results | `evidence-kit results --claim … --test …` | `references/results.md` |
| Docs, comments, formatting only | Nothing | `evidence-kit none --reason "…"` | — |

Read only the references you need. One primary artifact per claim; do not
record a tour of the app with no claim attached.

## 2. Record

Run the commands from the table. Pass `--claim` (the sentence) and `--files`
(the source files the claim covers; this is how later pushes mark evidence as
stale). Each command prints its status.

**Also give the full test results.** The report shows them next to your claims, so
that the reviewer sees the tests that failed, needed a retry or did not run.
Without them it says that it covers only the claims. Run all the tests once with
`evidence-kit run --kind test --scope all` when `.evidence.json` has
`test_results`, or import a Playwright JSON or JUnit XML file with
`evidence-kit results --file F`. Read `references/results.md`. Never leave out
results because they have failures.

Statuses mean:

- **PROVEN** — the artifact visibly shows the claim is true. The report says
  "Proven by a run" when a command measured it, and "Reviewed by the agent"
  when you marked it yourself.
- **FAILED** — the run executed and the claim is false, or the product errored.
- **NOT-EVIDENCED** — nothing you could run shows it (with the reason why).
- **MEASURED** — a benchmark with no pass/fail expectation; numbers only.
- **SKIPPED** — no evidence needed (`evidence-kit none`).

Benchmarks, regression checks and transcripts set their status from the run.
You can lower that status with `set` (for example, PROVEN to NOT-EVIDENCED) and
undo it, but `set` refuses to improve what the run gave: run the check again
instead. The report says when you lowered a result.
Videos and screenshots start as NOT-EVIDENCED until you review them (step 3).

## 3. Review your own evidence

This replaces human approval, so do it every time:

- **Video:** `ui record` prints preview frames. Open each PNG and look at
  it (the Read tool in Claude Code, `view_image` in Codex). Confirm the frames show the claimed state, captions are legible, the
  app shows no error toasts or blank screens, and anything sensitive is
  covered by a redaction. Then mark it, with one `--reason` for each step that
  the frames show, in order:
  `evidence-kit set <id> --status PROVEN --reason 'The user selects "Archived".' --reason 'Only the 3 archived projects show.'`
  If something is wrong, fix the flow and record again.
- **Screenshots:** open every image the same way before marking PROVEN.
- **Transcripts:** read the output. A zero exit code with output that does not
  show the claim is NOT-EVIDENCED, not PROVEN: lower it with `set`. Without
  `--expect-output`, the report says that only the exit code was checked. evidence-kit writes a short
  reason ("The command completed without errors."). Replace it with what the
  output shows when that says more:
  `evidence-kit set <id> --reason 'The command printed a header row with the columns "id" and "name".'` Masking runs automatically, but
  scan for anything it missed (real emails, customer names, internal hosts).
- **Benchmarks:** check the runs are believable (no failed runs, spread not
  enormous). If p is high, add runs rather than claiming a win.

Honesty rules:

- Never mark PROVEN unless the artifact itself shows the claim.
- A FAILED or flaky result is the result. Do not delete it and re-run until it
  is green. You may re-run once after fixing the harness (server not up, wrong
  port, missing browser) and must say so with `--notes`.
- If the product is wrong, either fix the product and record again, or leave
  the claim FAILED. Never reword a claim to match whatever passed.
- Use fixture accounts and fake data only. Never record production, real
  customer data, or real secrets.

## 4. Post

Record the evidence before you open the PR, so it is there when the reviewer
arrives. Open the PR if it does not exist yet (`gh pr create …`). Then:

```bash
evidence-kit post            # uses the PR for the current branch
evidence-kit post --pr 123   # or name it
```

It writes the evidence as the PR's "Evidence" artifact (a GitHub pull request
artifact), uploads videos and screenshots inline, and replaces the previous
evidence, so there is always exactly one. If the repo cannot take artifacts,
it says so and posts one `## Evidence` comment instead; that is expected, not
an error. The evidence starts with a plain verdict and a table of claims;
commands and output go under a collapsed "Technical details". After an
artifact, `post` also updates the `evidence` status, because GitHub
sends no event for artifacts.
Before you post, run `evidence-kit render` and fix any `writing` warnings. `--dry-run` prints the markdown without posting.
When someone asks for the evidence as a file, `evidence-kit render --html FILE`
writes one HTML file with the media and the full test list in it.
If it warns that media could not be attached, or that it could not update the
`evidence` status, read `references/posting.md`.

After every later push to the PR, re-record the evidence the new commits
affect and run `evidence-kit post` again. The `evidence`
status goes back to pending when the posted evidence is for an older commit.

## 5. Report

End with: the PR URL, one line per claim with its status, and anything you
could not prove and why. Do not paste the whole evidence back.

## When running unattended (CI, software factory)

- Do not ask questions. Take the most reasonable reading, and record decisions
  in `--notes` on the relevant entry so the reviewer sees them.
- If the app cannot start in this environment, do not fake UI evidence: record
  what you can (tests, transcripts, benchmarks) and mark the UI claim
  NOT-EVIDENCED with the blocker as the reason.
- A CI runner is thrown away after the job, so record every claim for the
  current HEAD in one run. Locally, keep `.evidence/` between pushes: entries
  from earlier commits are reused, and marked in the evidence when later
  commits touched the files they cover.
