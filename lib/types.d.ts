export interface Benchmark {
  name: string;
  claim?: string;
  cmd?: string;
  copy?: string[];
  files?: string[];
}

export interface Gate {
  require_current: boolean;
  allow_failed: boolean;
  fail_on_test_failures: boolean;
  skip_label: string;
  status_context: string;
}

export interface Config {
  base: string;
  app: { start: string | null; url: string | null; ready: string | null; port: number; credentials_file: string | null };
  ui_globs: string[];
  setup: string | null;
  test: string | null;
  test_results: string | null;
  benchmarks: Benchmark[];
  media: { max_mb: number; width: number; fps: number };
  post: { target: string; artifact_name: string };
  gate: Gate;
  transcript: { max_lines: number };
}

export interface Media {
  path: string;
  screen?: string;
  width?: number;
  role?: string | null;
}

export interface Test {
  name: string;
  status: string;
  message?: string;
}

export interface TestRun {
  format: string;
  tests: Test[];
  errors: string[];
  partial: boolean;
}

export interface ResultsSide extends Omit<TestRun, "partial"> {
  commit: string;
  scope: string | null;
  origin: string;
}

export interface Results {
  base?: ResultsSide;
  head?: ResultsSide;
}

export interface Entry {
  id: string;
  kind: string;
  claim: string;
  status: string;
  reason?: string;
  source?: string;
  run_status?: string;
  original_claim?: string;
  notes?: string;
  rerun?: string;
  files: string[];
  media: Media[];
  data: any;
  head: string;
  created_at?: string;
}

export interface Manifest {
  version: number;
  branch: string;
  base: { ref: string; sha: string };
  head: string;
  updated_at: string;
  entries: Entry[];
  results?: Results;
}

export type Log = (message: string) => void;

/** The values that node:util's parseArgs gives for `Options`. */
export type OptionValues<Options> = {
  [Name in keyof Options]?: Options[Name] extends { multiple: true } ? string[] : Options[Name] extends { type: "boolean" } ? boolean : string;
};
