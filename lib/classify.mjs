import { matchAny } from "./glob.mjs";

// Heuristics that suggest which kinds of evidence a change needs. The agent
// makes the final call; this only gives it a grounded starting point.

const RULES = {
  docs: ["**/*.md", "**/*.mdx", "**/*.rst", "**/*.txt", "docs/**", "LICENSE*", "CHANGELOG*", ".github/ISSUE_TEMPLATE/**"],
  test: [
    "**/*.test.*",
    "**/*.spec.*",
    "**/*_test.*",
    "**/test_*.py",
    "**/tests/**",
    "**/test/**",
    "**/__tests__/**",
    "**/spec/**",
  ],
  ui: [
    "**/*.{tsx,jsx,vue,svelte,astro}",
    "**/*.{css,scss,sass,less,styl}",
    "**/*.{html,htm,hbs,handlebars,ejs,pug,njk,liquid,erb,haml,slim}",
    "**/*.blade.php",
    "**/*.twig",
    "**/{components,pages,views,layouts,screens,ui,templates,public,static,assets,styles}/**",
    "**/tailwind.config.*",
  ],
  api: [
    "**/{routes,router,controllers,handlers,endpoints,api,resolvers,graphql}/**",
    "**/*.proto",
    "**/{openapi,swagger}.{json,yaml,yml}",
    "**/*.{graphql,gql}",
  ],
  migration: ["**/{migrations,migrate,db/migrate,alembic}/**", "**/*.sql", "**/schema.prisma", "**/schema.rb"],
  cli: ["**/{cmd,bin,cli,commands,console}/**", "**/main.{go,rs,py}", "**/__main__.py", "**/cli.{js,mjs,ts,py,rb}"],
  bench: ["**/{bench,benches,benchmark,benchmarks,perf}/**", "**/*.bench.*", "**/*_bench*", "**/bench_*", "**/*benchmark*"],
  deps: [
    "**/package.json",
    "**/{package-lock.json,pnpm-lock.yaml,yarn.lock,bun.lockb}",
    "**/{go.mod,go.sum,Cargo.toml,Cargo.lock,Gemfile,Gemfile.lock,composer.json,composer.lock}",
    "**/{requirements*.txt,pyproject.toml,poetry.lock,uv.lock,Pipfile,Pipfile.lock}",
  ],
  build: [
    "**/{Dockerfile,docker-compose*.yml,compose*.yml,Makefile,justfile}",
    "**/{webpack,vite,rollup,esbuild,tsup,turbo,next,nuxt,svelte,astro}.config.*",
    "**/tsconfig*.json",
    ".github/workflows/**",
  ],
};

const PERF_WORDS = /\b(perf|performance|optimi[sz]e|optimi[sz]ation|faster|speed ?up|latency|throughput|memory|allocation|cache|caching|n\+1|slow|benchmark)\b/i;
const FIX_WORDS = /\b(fix(e[sd])?|bug|regression|crash|broken|error|issue|hotfix|patch)\b/i;
const REFACTOR_WORDS = /\b(refactor|cleanup|clean up|rename|restructure|extract|simplify)\b/i;

/**
 * @param {object} input
 * @param {string[]} input.files changed files
 * @param {string} [input.text] PR title, body and commit messages
 * @param {string[]} [input.uiGlobs] repo-specific UI globs
 * @param {Array<{name:string}>} [input.benchmarks] configured benchmarks
 */
export function classify({ files, text = "", uiGlobs = [], benchmarks = [] }) {
  /** @type {Record<string, string[]>} */
  const by = Object.fromEntries(Object.keys(RULES).map((k) => [k, []]));
  for (const f of files) {
    for (const [kind, globs] of Object.entries(RULES)) {
      const extra = kind === "ui" ? uiGlobs : [];
      if (matchAny(f, [...globs, ...extra])) by[kind].push(f);
    }
  }
  // A test file under components/ is a test, not UI.
  by.ui = by.ui.filter((f) => !by.test.includes(f));
  const source = files.filter((f) => !by.docs.includes(f) && !by.test.includes(f));

  const suggestions = [];
  const add = (kind, reason, matched = []) => suggestions.push({ kind, reason, files: matched });

  if (files.length && source.length === 0 && by.test.length === 0) {
    return {
      suggestions: [{ kind: "none", reason: "Only documentation changed.", files: by.docs }],
      files_by_kind: by,
      signals: {},
    };
  }

  const perf = PERF_WORDS.test(text) || by.bench.length > 0;
  const fix = FIX_WORDS.test(text);
  const refactor = REFACTOR_WORDS.test(text);

  if (by.ui.length) add("video", "UI files changed; a short recording shows the change working.", by.ui);
  if (by.ui.length && /\b(style|css|layout|spacing|color|colour|theme|font|align|responsive|mobile)\b/i.test(text))
    add("screenshots", "Looks like a visual/layout change; before/after screenshots fit.", by.ui);
  if (fix && by.test.length) add("regression", "Bug fix with test changes; show the new test failing on base and passing here.", by.test);
  else if (fix) add("regression", "Bug fix without a test change; add a test that reproduces the bug, then show fail-before/pass-after.", []);
  if (perf) {
    const reason = benchmarks.length
      ? `Performance-related change; run the configured benchmark(s) A/B: ${benchmarks.map((b) => b.name).join(", ")}.`
      : "Performance-related change; run an A/B benchmark of the affected path on base vs. this branch.";
    add("benchmark", reason, by.bench);
  } else if (refactor && benchmarks.length) {
    add("benchmark", "Refactor of code with configured benchmarks; show no regression (expect same).", []);
  }
  if (by.api.length) add("api", "API surface changed; capture the request/response that shows the new behavior.", by.api);
  if (by.migration.length) add("migration", "Schema/migration changed; capture migrate up/down output and the schema diff.", by.migration);
  if (by.cli.length) add("cli", "CLI code changed; capture the command, its output and exit code.", by.cli);
  if (by.deps.length) add("build", "Dependencies changed; show the build and test suite pass (and bundle size if relevant).", by.deps);
  else if (by.build.length) add("build", "Build/CI configuration changed; show the build passing.", by.build);
  if (refactor && !suggestions.some((s) => s.kind !== "build"))
    add("test", "Refactor; show the existing test suite passing (behavior unchanged).", []);
  if (suggestions.length === 0)
    add("test", "No specific surface detected; show the tests that cover the changed code passing, or a transcript of the changed behavior.", source);

  return { suggestions, files_by_kind: by, signals: { perf, fix, refactor } };
}
