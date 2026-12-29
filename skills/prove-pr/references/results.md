# Test results for the whole branch

The claims show what you chose to prove. The test results show the rest: which
tests passed, which failed, which needed a retry and which did not run. The
report puts them right after the claims table. Without them it says: "No full
test results were provided. This report covers only the claims below." Missing
results are never an error.

## Where the results come from

evidence-kit reads two formats:

- **Playwright JSON**: the `json` reporter with an `outputFile`. Do not set
  `onlyFailures`: evidence-kit refuses such a file, because the tests that
  passed are not in it.
- **JUnit XML**: most test tools can write it. The table below has examples.

| Tool | How to write the file |
|---|---|
| Playwright | `reporter: [["json", { outputFile: "test-results/results.json" }]]` |
| Vitest | `npx vitest run {files} --reporter=default --reporter=junit --outputFile.junit=test-results/junit.xml` |
| pytest | `pytest {files} --junitxml=test-results/junit.xml` |
| Node | `node --test --test-reporter=junit --test-reporter-destination=junit.xml {files}` |

**Without being asked:** set `test_results` in `.evidence.json` to the file that
the `test` command writes. The path starts at the root of the repository.

```json
{ "test": "npx playwright test {files}", "test_results": "test-results/results.json" }
```

After `regress` and `run --kind test`, evidence-kit reads that file on each side
that ran, but only if that run wrote it. A file from an earlier run is ignored.
Run all the tests once, and say that they are all:

```bash
evidence-kit run --kind test --claim "All the tests pass." --scope all -- npx playwright test
```

**From a file:** when the tests ran somewhere else, import the file.

```bash
evidence-kit results --file results.json --base-file base-results.json --scope all
```

`--commit` and `--base-commit` name the commits that the tests ran on. The
defaults are the current commit and the merge base. Give the real commit: the
report marks results from an older commit.

## Scope

`--scope all` says that the results cover all the tests, and `--scope some` that
they cover only a part. `regress` always records `some`. Without `--scope`, the
report says that nobody recorded it. Do not say `all` for a part of the tests.

Runs of evidence-kit on the same commit add up: a later run of three tests does
not hide a failure in the others. An import, or a run with `--scope all`,
replaces the results for that side.

## Claims from named tests

When a test in the results already shows a claim, use it:

```bash
evidence-kit results --claim "An empty cart costs 0." --test "an empty cart costs 0"
```

Give `--test` the full name, or the end of it. Give it again for more tests. An
unknown name, or one that fits several tests, is an error that lists close
matches. The status comes from the results, so it counts as a run:

| The named tests on this branch | Status |
|---|---|
| All pass | PROVEN |
| Any fails | FAILED |
| Any was skipped, is missing, or passed only on a retry | NOT-EVIDENCED |

For a bug fix, add `--fails-on-base`. The tests must then also fail on the base,
or the claim is NOT-EVIDENCED. Check the failure on the base: it must be the
bug, not a missing import. New results update these claims.

## What a file can hide

- JUnit has no common way to record a retry. evidence-kit reads the one that
  Surefire and Playwright (`includeRetries`) write, and the repeated tests of
  pytest-rerunfailures. Vitest's file does not show retries.
- A tool can list each attempt as a separate test. Then a failed test and a
  passed test with the same name show, with a number after each.
- jest-junit leaves out a test file that did not load, unless you set its
  `reportTestSuiteErrors` option. When evidence-kit runs the command, the report
  says that the command failed but no test did.
- Playwright's JUnit file does not name the project. Use its JSON file when you
  have more than one project.

## A long list of tests

A comment has a size limit, so the report can leave out tests and then says how
many. `evidence-kit render --html FILE` writes every test. Say in the evidence
that the full list is in that file only if the reviewer can open it.

## A red status for failures

`gate.fail_on_test_failures: true` in `.evidence.json` on the default branch
turns the `evidence` status red when the results have failures on this branch,
or problems outside the tests. It is off by default.
