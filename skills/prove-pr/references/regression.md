# Bug fixes: fail on base, pass here

The strongest evidence for a fix is a test that reproduces the bug: it fails on
the base commit and passes on this branch. `evidence-kit regress` proves both
halves in one command.

1. Write (or update) a test that exercises the exact bug from the report: the
   input that broke and the result that should happen. Name it after the bug.
   Commit it together with the fix.
2. Run:

   ```bash
   evidence-kit regress \
     --claim "An empty CSV no longer crashes the importer (#412)" \
     --tests tests/import/empty-csv.test.ts \
     --files src/import/csv.ts
   ```

   It creates a worktree of the base commit, copies the test file(s) from HEAD
   into it, runs `setup` there, runs the test command against the old code,
   then runs it on this branch.

   The test command comes from `--test-cmd` or `.evidence.json` → `test`.
   `{files}` in the command is replaced with the test files; without it they
   are appended. Examples:
   `"npx vitest run {files}"`, `"pytest -q {files}"`, `"go test ./importer -run TestEmptyCSV"`
   (no `{files}` needed when the command selects the test itself),
   `"bundle exec rspec {files}"`, `"cargo test --test empty_csv"`.

3. Verdict:
   - base fails, head passes → **PROVEN**
   - head fails → **FAILED** (the fix does not work yet)
   - both pass → **NOT-EVIDENCED**: the test does not reproduce the bug. Make
     the test more faithful to the report and try again; do not post a test
     that passes on both sides as proof.

Check the base output tail in `evidence-kit status --json`: the base failure
should be the bug (the crash, the wrong value), not an unrelated error such as
a missing import or a fixture that only exists on this branch. If it is
unrelated, the evidence is not valid: fix the test so it only uses things that
exist on base.

When `.evidence.json` names the results file in `test_results`, `regress` also
adds these tests to the test results in the report, on both sides, and the report
says that they cover only some of the tests. See `results.md`.

Use `--isolate-head` to run this branch's side in a clean worktree too (slower;
use when the working tree has uncommitted or generated files that could affect
the run).
