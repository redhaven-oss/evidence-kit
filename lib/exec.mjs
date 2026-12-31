import { spawnSync } from "node:child_process";

/** @typedef {{ cwd?: string, env?: NodeJS.ProcessEnv, input?: string, timeoutMs?: number, captureStdout?: boolean }} RunOptions */

/** @param {NodeJS.ErrnoException | undefined} error */
const errorCode = (error) => error?.code;

/**
 * Run a command without a shell. Returns { code, stdout, stderr }.
 * Never throws on a non-zero exit; callers decide what a failure means.
 * @param {string} file
 * @param {string[]} [args]
 * @param {RunOptions} [opts]
 */
export function run(file, args = [], opts = {}) {
  const res = spawnSync(file, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    input: opts.input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: opts.timeoutMs,
  });
  if (errorCode(res.error) === "ENOENT") {
    return { code: 127, stdout: "", stderr: `${file}: command not found`, missing: true };
  }
  return {
    code: res.status ?? (res.signal ? 128 : 1),
    signal: res.signal ?? null,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    timedOut: errorCode(res.error) === "ETIMEDOUT",
  };
}

/**
 * Run a shell command line (bash -lc is avoided so the user's profile does not
 * leak into evidence). stdout and stderr are interleaved into `output` in the
 * order the process wrote them, by redirecting stderr into stdout.
 * @param {string} command
 * @param {RunOptions} [opts]
 */
export function runShell(command, opts = {}) {
  const started = process.hrtime.bigint();
  const res = spawnSync("bash", ["-c", `${command} 2>&1`], {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: opts.timeoutMs,
  });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return {
    code: res.status ?? (res.signal ? 128 : 1),
    signal: res.signal ?? null,
    output: res.stdout ?? "",
    ms,
    timedOut: errorCode(res.error) === "ETIMEDOUT",
  };
}

/**
 * Run a shell command and return only how long it took and its exit code.
 * @param {string} command
 * @param {RunOptions} [opts]
 */
export function timeShell(command, opts = {}) {
  const started = process.hrtime.bigint();
  const res = spawnSync("bash", ["-c", command], {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: ["ignore", opts.captureStdout ? "pipe" : "ignore", "pipe"],
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: opts.timeoutMs,
  });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return {
    code: res.status ?? (res.signal ? 128 : 1),
    ms,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

export function which(bin) {
  const res = spawnSync("bash", ["-c", `command -v ${JSON.stringify(bin)}`], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

/** Quote one argument for bash. */
export function shellQuote(s) {
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}
