import os from "node:os";

// Patterns for secrets that commonly end up in terminal output or HTTP
// transcripts. Each match is replaced with a fixed placeholder so the shape of
// the output stays readable.
/** @type {[RegExp, string][]} */
const PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[REDACTED GITHUB TOKEN]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED GITHUB TOKEN]"],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED API KEY]"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED API KEY]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED SLACK TOKEN]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED AWS KEY ID]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED JWT]"],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  [/((?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@]+:)[^\s@/]+@/gi, "$1[REDACTED]@"],
  [
    /((?:"|')?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|session|cookie|authorization)(?:"|')?\s*[:=]\s*)(?!"?\[REDACTED|(?:Bearer|Basic|Token)\s+\[REDACTED)("[^"\n]*"|'[^'\n]*'|[^\s,;&}\n]+)/gi,
    "$1[REDACTED]",
  ],
  [/(set-cookie:\s*[^=;\s]+=)[^;\n]+/gi, "$1[REDACTED]"],
];

const SENSITIVE_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|SESSION|COOKIE|AUTH)/i;

/** Literal values of sensitive-looking environment variables, longest first. */
function envSecrets(env) {
  const values = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < 6) continue;
    if (SENSITIVE_ENV.test(name)) values.push(value);
  }
  return values.sort((a, b) => b.length - a.length);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Mask secrets in text. Returns { text, count } where count is the number of
 * replacements made.
 */
export function mask(text, { env = process.env, home = os.homedir(), paths = {} } = {}) {
  let out = String(text ?? "");
  let count = 0;
  // Replace absolute paths (worktrees, the repo root) with short labels first,
  // longest first so a worktree inside the root wins.
  for (const [from, to] of Object.entries(paths).sort((a, b) => b[0].length - a[0].length)) {
    if (from && from.length > 1) out = out.split(from).join(to);
  }
  for (const value of envSecrets(env)) {
    const re = new RegExp(escapeRegExp(value), "g");
    out = out.replace(re, () => {
      count++;
      return "[REDACTED ENV]";
    });
  }
  for (const [re, replacement] of PATTERNS) {
    out = out.replace(re, (...args) => {
      count++;
      // Re-run the replacement for this single match so $1 works.
      return args[0].replace(new RegExp(re.source, re.flags.replace("g", "")), replacement);
    });
  }
  if (home && home.length > 1) {
    out = out.split(home).join("~");
  }
  return { text: out, count };
}
