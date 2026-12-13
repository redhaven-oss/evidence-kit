# Posting and the CI gate

## How media gets onto the PR

`evidence-kit post` writes the Evidence markdown with each video and image
referenced as a local path, then runs `gh pr comment --body-file … --attach …`.
gh (2.99 or later) uploads each file to GitHub's own attachment storage and
rewrites the reference to the uploaded URL, so videos play inline and images
show inline. Nothing is committed to the repo, so it costs no git storage.
After posting, evidence-kit re-reads the comment and fixes any reference gh
appended instead of rewriting, then deletes the previous evidence comment.

`--target body` puts the section in the PR description instead (between
`<!-- evidence-kit:start -->` and `<!-- evidence-kit:end -->` markers).

## Tokens

GitHub's attachment upload accepts:

- an OAuth login from `gh auth login`;
- a classic personal access token;
- a fine-grained personal access token with write access to the repo.

It rejects GitHub App installation tokens (`ghs_…`), which includes the
`GITHUB_TOKEN` that GitHub Actions provides, and gh refuses App user-to-server
tokens (`ghu_…`). With those, `post` still posts all text evidence, replaces
each video or image with a "not attached" note, and warns.

For an unattended agent in CI, store a personal token (ideally one for a
dedicated bot account with write access only to the repos it works on) as a
secret and expose it as `GH_TOKEN` to the step that runs `evidence-kit post`.

Size limits: GitHub accepts videos up to 10 MB on free plans (100 MB on paid
plans) and images up to 10 MB. evidence-kit re-encodes videos to H.264 MP4
under `media.max_mb` (default 10) automatically. Raise it in `.evidence.json`
if your repos are on a paid plan.

Private repositories: uploaded files are only visible to people with access to
the repo. On GitHub Enterprise Server, uploaded media can be viewed by anyone
with the URL; avoid sensitive content there.

## The gate

`templates/workflows/evidence-gate.yml` (installed by `evidence-kit init --ci`)
runs `evidence-kit check --set-status` on every PR event and every PR comment.
It sets a commit status named `evidence` on the PR head:

- failure — no evidence comment, evidence for an older commit
  (`gate.require_current`), or a FAILED claim (unless `gate.allow_failed`);
- success — current evidence with no FAILED claims, a `none` entry, or the
  `no-evidence` label on the PR.

Require the `evidence` status in a ruleset or branch protection, not the
`evidence-gate / gate` job. The job runs again on every PR comment, and those
comment-triggered runs are not attached to the PR, so the first run's result
(before any evidence was posted) would stay on the PR. With `--set-status` the
job exits 0 whatever the verdict and fails only if it could not write the
status; the status is what changes. GitHub lets you pick `evidence` as a
required check only after it has reported once, so let the gate run on one PR
first. The gate needs only the built-in token. It reads its settings from the default branch's
`.evidence.json`, so a PR cannot loosen its own gate.
