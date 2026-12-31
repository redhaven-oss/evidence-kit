import { runShell } from "./exec.mjs";
import { mask } from "./mask.mjs";

export function truncateLines(text, maxLines) {
  const lines = text.replace(/\s+$/, "").split("\n");
  if (lines.length <= maxLines) return { text: lines.join("\n"), truncated: false, total: lines.length };
  const head = Math.ceil(maxLines * 0.6);
  const tail = maxLines - head;
  return {
    text: [...lines.slice(0, head), `… [${lines.length - maxLines} lines omitted] …`, ...lines.slice(-tail)].join("\n"),
    truncated: true,
    total: lines.length,
  };
}

/** Strip ANSI color codes and carriage-return progress noise. */
export function cleanTerminal(text) {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .split("\n")
    .map((line) => (line.includes("\r") ? line.split("\r").filter(Boolean).pop() ?? "" : line))
    .join("\n");
}

/**
 * Run one command and turn it into a transcript entry's data + status.
 * Status rules:
 *  - exit code differs from expectExit           -> FAILED
 *  - expectOutput given and not found in output   -> FAILED
 *  - no exit code and no output expected          -> NOT-EVIDENCED
 *  - otherwise                                    -> PROVEN
 * @param {{ command: string, cwd?: string, env?: NodeJS.ProcessEnv, maxLines?: number, expectExit?: number | null, expectOutput?: string | null, timeoutMs?: number }} opts
 */
export function captureTranscript({ command, cwd, env, maxLines = 200, expectExit = 0, expectOutput = null, timeoutMs }) {
  const res = runShell(command, { cwd, env, timeoutMs });
  const cleaned = cleanTerminal(res.output);
  const paths = cwd ? { [cwd]: "." } : {};
  const masked = mask(cleaned, { env: env ?? process.env, paths });
  const shownCommand = mask(command, { env: env ?? process.env }).text;
  const cut = truncateLines(masked.text, maxLines);
  // Plain sentences for the reviewer (references/writing.md). The exit code and the
  // pattern go to the technical details, from `data`.
  const expectsFailure = expectExit !== null && expectExit !== undefined && Number(expectExit) !== 0;
  const problems = [];
  if (res.timedOut) problems.push("The command did not finish in time.");
  else if (expectExit !== null && expectExit !== undefined && res.code !== Number(expectExit))
    problems.push(expectsFailure ? "The command did not fail in the expected way." : "The command failed.");
  if (expectOutput) {
    const re = new RegExp(expectOutput, "m");
    if (!re.test(cleaned)) problems.push("The output does not have the expected text.");
  }
  const nothingChecked = (expectExit === null || expectExit === undefined) && !expectOutput;
  return {
    status: problems.length ? "FAILED" : nothingChecked ? "NOT-EVIDENCED" : "PROVEN",
    reason: problems.length
      ? problems.join(" ")
      : nothingChecked
        ? "The command ran, but the run did not check its result."
        : `${expectsFailure ? "The command failed, as expected." : "The command completed without errors."}${expectOutput ? " Its output has the expected text." : ""}`,
    data: {
      command: shownCommand,
      exit: res.code,
      ms: Math.round(res.ms),
      output: cut.text,
      lines: cut.total,
      truncated: cut.truncated,
      masked: masked.count,
      expect_exit: expectExit,
      expect_output: expectOutput,
    },
  };
}
