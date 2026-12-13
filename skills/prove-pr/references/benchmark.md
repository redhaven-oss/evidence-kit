# A/B benchmarks

`evidence-kit bench` runs the same command on the base commit and on HEAD, each
in its own clean git worktree, on the same machine, interleaved (base, head,
head, base, …) so machine drift hits both sides equally. It reports median,
mean, p95, min, max and standard deviation per side, the change in the median,
and a Mann–Whitney U p-value (a rank test that does not assume normal timing
distributions).

## Pick the command

Benchmark the code path the claim is about, as narrowly as you can:

- A repo benchmark: `npm run bench -- export`, `go test -bench=Export -run=^$ ./export`,
  `cargo bench --bench export`, `pytest --benchmark-only -k export`.
- A script that exercises the path: `node bench/export.mjs 100000`.
- A CLI invocation on a fixture: `./target/release/mytool convert fixtures/big.csv`.

The command must work on **both** sides. If the benchmark script is new in
this PR, commit it and pass `--copy bench/export.mjs` (comma-separated for
several): evidence-kit copies those files from HEAD into the base worktree so
both sides run the same harness against their own code. The harness must then
only use APIs that exist on base.

## Two modes

- `--mode time` (default): wall-clock time of the whole command. Good when the
  command is mostly the work being measured. Startup cost is included, so
  measure something that takes at least ~100 ms.
- `--mode value`: the command prints the metric itself (ns/op, ops/sec, bytes,
  bundle size). evidence-kit reads the last number printed, or the first
  capture group of `--value-regex`. Set `--unit` (e.g. `ns/op`, `KB`).
  Prefer this for language benchmark harnesses, which are more precise than
  timing a process.

Examples:

```bash
# A speed-up
evidence-kit bench --claim "Exporting 100k rows is at least 20% faster than on main" \
  --cmd "node bench/export.mjs 100000" --setup "npm ci" \
  --runs 12 --expect lower --min-change 20 --files src/export.ts

# Go benchmark, metric printed by the harness
evidence-kit bench --claim "Parse allocates less per op" \
  --cmd "go test -run=^$ -bench=BenchmarkParse -benchmem ./parser" \
  --mode value --value-regex "([0-9.]+) B/op" --unit "B/op" --expect lower --runs 8

# Refactor: prove nothing got slower
evidence-kit bench --claim "The router refactor does not slow down request matching" \
  --name router --expect same --min-change 5

# Bundle size
evidence-kit bench --claim "The new chart component adds under 5% to the bundle" \
  --cmd "npm run build >/dev/null && du -k dist/assets/*.js | awk '{s+=\$1} END {print s}'" \
  --mode value --unit KB --runs 1 --warmup 0 --expect same --min-change 5
```

`--name` uses a preset from `.evidence.json` → `benchmarks`.

## Reading the verdict

- `--expect lower|higher` with `--min-change P`: PROVEN when the median moved
  the expected way by at least P% and p < 0.05; FAILED when it moved the wrong
  way by that much; otherwise NOT-EVIDENCED (the run could not tell).
- `--expect same` with `--min-change P`: PROVEN when the median is within ±P%.
- No `--expect`: MEASURED, numbers only.

Use at least 8–10 runs for timing claims; with fewer, the p-value cannot get
small. With `--runs 1` (deterministic metrics like bundle size) there is no
p-value, so use `--expect same` or no expectation.

## Honesty

- Report the number you got. If the speed-up is 12% and you claimed 20%, change
  nothing: it is NOT-EVIDENCED or FAILED. Then decide whether to improve the
  code or to restate the claim **before** running again, and say so in
  `--notes`.
- Shared CI runners are noisy. If the spread is large (stddev more than ~10% of
  the median), say so in `--notes` and rely on `--mode value` metrics where
  possible.
- Never benchmark against production or shared services.
