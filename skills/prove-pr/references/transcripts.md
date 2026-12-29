# Transcripts: CLI, API, migrations, builds, tests

`evidence-kit run` runs one shell command from the repo root, captures stdout
and stderr in order, strips terminal colors, masks secrets, and stores the
command, output, exit code and duration. The evidence shows it as a code block,
folded when it is longer than 20 lines.

```bash
evidence-kit run --kind cli --claim "export --format csv writes a header row" \
  --expect-output "^id,name,total$" --files src/export.ts -- \
  ./bin/mytool export --format csv --limit 3
```

Status: PROVEN when the exit code matches `--expect-exit` (default 0; use
`--expect-exit 2` for an expected error, `any` to ignore it) **and** the output
matches `--expect-output` when given. Otherwise FAILED. With `--expect-exit any`
and no `--expect-output`, nothing is checked, so it is NOT-EVIDENCED. Always give
`--expect-output` when the claim is about output: a zero exit code alone
proves little, and the report then says that the run did not check the output.
`set` can lower the status of a run but not improve it.

The command should be the thing a reviewer would run to see the change. Prefer
a small script under `evidence/` (committed) when it takes several steps, and
make it exit non-zero when the claim is false, so it is both the demo and the
check.

## By kind

**cli** — the new flag, subcommand, output format or error message. Use a
fixture input checked into the repo. If the output is long, pipe through
`head` or pick the lines that matter, but do not hide errors.

**api** — the request and the response that show the new behavior, against the
locally running app with a fixture token:

```bash
evidence-kit run --kind api --claim "POST /orders returns 201 with the saved sku" \
  --expect-output '"sku": ?"WIDGET-1"' -- \
  bash -c 'curl -sS -i -X POST http://localhost:3000/orders \
    -H "authorization: Bearer test-token" -H "content-type: application/json" \
    -d "{\"sku\":\"WIDGET-1\",\"qty\":2}"'
```

Bearer tokens, cookies, JWTs, API keys and passwords are masked automatically,
and so are the values of environment variables whose names look secret. Still
use fake credentials only.

**migration** — run the migration up, show the schema change, run it down:

```bash
evidence-kit run --kind migration --claim "The orders.status column is added and removed cleanly" -- \
  bash -c 'npm run db:migrate && npm run db:schema -- orders && npm run db:rollback'
```

Use a local or throwaway database only.

**build** — for dependency bumps and build-config changes: the build and the
test suite pass. Keep it to the summary lines when the full log is huge
(`npm test 2>&1 | tail -40`), and add a bundle-size A/B with
`evidence-kit bench --mode value` when size could change.

**test** — for refactors with no visible behavior change: the tests that cover
the changed code pass. Narrow to those tests so the transcript is readable. With
`test_results` in `.evidence.json`, evidence-kit also puts the results of each
test in the report. Add `--scope all` when the command ran all the tests. See
`results.md`.

## Video of a terminal

If a moving picture really helps (an interactive TUI, progress output), record
it with a tool you have — for example `vhs demo.tape` or
`asciinema rec` + `agg` to a GIF/MP4 — then attach it with
`evidence-kit media --kind cli --file demo.mp4 --claim "…"`, and keep a text
transcript too: text is searchable and reviewable, a GIF is not.
