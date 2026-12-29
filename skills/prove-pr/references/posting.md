# Posting and the evidence status

## Where the evidence goes

`post.target` in `.evidence.json` (or `evidence-kit post --target …`):

- `artifact` (default): a pull request artifact named "Evidence"
  (`post.artifact_name`). Pull request artifacts are a GitHub public preview:
  Markdown documents on the PR, kept in versions, each tied to a commit. `post`
  writes one with `PUT /repos/{owner}/{repo}/pulls/{n}/artifacts/Evidence`,
  linked to the PR head commit, so every post replaces it. An artifact is
  Markdown only, so `post` first uploads each video and image to GitHub's
  attachment storage (the same request `gh --attach` makes) and links the
  uploaded URL. If GitHub refuses the artifact, `post` warns with the HTTP
  error and posts a comment instead, reusing the files it already uploaded.
  This happens when the repo does not have the feature, the token may not
  write artifacts, or the preview API changed. After an artifact, `post`
  deletes this poster's older evidence comments.
- `comment`: `gh pr comment --body-file … --attach …`. gh (2.99 or later)
  uploads each file and rewrites the reference to the uploaded URL, so videos
  play inline and images show inline. evidence-kit re-reads the comment, fixes
  any reference gh appended instead of rewriting, then deletes the previous
  evidence comment.
- `body`: a section of the PR description, between
  `<!-- evidence-kit:start -->` and `<!-- evidence-kit:end -->`.

Nothing is committed to the repo, so media costs no git storage.

`evidence-kit render --html FILE` writes the evidence as one HTML file that opens
offline. `post` does not upload it.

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

## The evidence status

`templates/workflows/evidence-gate.yml` (installed by `evidence-kit init --ci`)
runs `evidence-kit check --set-status` on every PR event and every PR comment.
It reads evidence comments, the PR description and pull request artifacts, and
sets a commit status named `evidence` on the PR head:

- pending — no evidence, or evidence for an older commit
  (`gate.require_current`);
- failure — a FAILED claim (unless `gate.allow_failed`), or failures in the test
  results on this branch when `gate.fail_on_test_failures` is true (off by default);
- success — current evidence with no FAILED claims, a `none` entry, or the
  `no-evidence` label on the PR.

The status informs reviewers and blocks nothing by itself. A team that wants to
enforce evidence can require the `evidence` status in a ruleset or branch
protection, not the `evidence-gate / gate` job. The job runs again on every PR comment, and those
comment-triggered runs are not attached to the PR, so the first run's result
(before any evidence was posted) would stay on the PR. With `--set-status` the
job exits 0 whatever the verdict and fails only if it could not write the
status; the status is what changes. GitHub lets you pick `evidence` as a
required check only after it has reported once, so let the workflow run on one PR
first. The workflow needs only the built-in token. It reads its settings from the default branch's
`.evidence.json`, so a PR cannot loosen its own check.

### Artifacts and the status

GitHub sends no event when an artifact is written, so the workflow does
not run after an artifact post by itself. Three things cover it:

1. `post` runs the check after it writes the artifact and sets the
   `evidence` status. It uses the base branch's settings, like the
   workflow. This needs a token that may write commit statuses: a classic token
   with `repo`, or a fine-grained token with "Commit statuses: write". Without
   that, `post` warns and the status stays as it was.
2. The agent workflow runs `evidence-kit check --set-status` as its last step,
   with the workflow's own token.
3. Anyone can run it by hand: Actions → evidence-gate → Run workflow,
   with the PR number.

If the check cannot read artifacts (an HTTP error), it goes on with comments and
the description, and its "no evidence" reason names the error.
