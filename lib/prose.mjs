// Checks that the text a reviewer reads follows the evidence writing rules
// (skills/prove-pr/references/writing.md), which are based on ASD-STE100
// Simplified Technical English. The checks only warn; they never block.

/** Word limits for one sentence, by field. STE: 20 for instructions, 25 for descriptions. */
export const SENTENCE_LIMITS = { claim: 20, reason: 25, notes: 25 };

/** Split text into sentences. Each line is its own unit, so numbered steps are checked one by one. */
export function sentences(text) {
  return String(text ?? "")
    .replace(/`[^`\n]*`/g, "CODE")
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(\d+[.)]|[-*])\s+/, ""))
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=["“'(]?[A-Z0-9])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

export function wordCount(sentence) {
  return sentence.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** @type {[RegExp, string][]} */
const TECHNICAL = [
  [/`/, "code formatting"],
  [/\bexit(ed)?( code)? -?\d+\b/i, "an exit code"],
  [/(^|\s)\/(?=[^\s/]*[\\^$*+?[\]{}|])[^\s/]+\/[gimsuy]*/, "a regular expression"],
  [/\bp\s*[=<>]\s*0?\.\d+/i, "a p-value"],
  [/(^|\s)[\w.-]+\/[\w./-]+\.(m?[jt]sx?|py|rb|go|rs|json|ya?ml|sh|sql|css|html|md)\b/, "a file path"],
];

/**
 * Warnings for one field of an entry. `field` is claim, reason or notes. Returns plain
 * sentences that say what to change; an empty list means the text follows the rules.
 */
export function proseWarnings(text, field) {
  const warnings = [];
  if (!text || !String(text).trim()) return warnings;
  const limit = SENTENCE_LIMITS[field] ?? 25;
  const list = sentences(text);
  if (field === "claim") {
    if (list.length > 1) warnings.push(`The claim has ${list.length} sentences. Write one fact in one sentence, or record more claims.`);
    if (/;/.test(String(text))) warnings.push("The claim joins facts with a semicolon. Write one fact in one sentence, or record more claims.");
  }
  for (const s of list) {
    const n = wordCount(s);
    if (n > limit) warnings.push(`A sentence has ${n} words. The limit is ${limit}. Make it shorter or split it: "${s.length > 70 ? `${s.slice(0, 67)}…` : s}"`);
  }
  if (field !== "notes") {
    for (const [re, what] of TECHNICAL) {
      if (re.test(String(text))) {
        warnings.push(`The ${field} contains ${what}. Write what it shows in words; the evidence puts commands and output in "Technical details".`);
        break;
      }
    }
  }
  return warnings;
}

/** All warnings for an entry, each prefixed with the field it is about. */
export function entryWarnings(entry) {
  return ["claim", "reason", "notes"].flatMap((field) => proseWarnings(entry?.[field], field).map((w) => `${field}: ${w}`));
}
