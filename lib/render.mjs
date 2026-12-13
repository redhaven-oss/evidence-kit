import path from "node:path";
import { filesChangedBetween, shortSha } from "./git.mjs";
import { mask } from "./mask.mjs";
import { isVideo } from "./media.mjs";

export const MARKER = "evidence-kit:v1";
/** The footer starts with this. `healBody` finds URLs that gh appended after it. */
export const FOOTER_START = "<sub>Evidence for commit";
const GITHUB_BODY_LIMIT = 65_000;

// The comment follows the evidence writing rules (skills/prove-pr/references/writing.md):
// a plain verdict first, then one short section for each claim, with the technical
// details collapsed. The marker and the status codes in it stay the same for the gate.
const RESULT = {
  PROVEN: "✅ Proven",
  FAILED: "❌ Failed",
  "NOT-EVIDENCED": "⚠️ Not proven",
  MEASURED: "📏 Measured",
  SKIPPED: "⏭️ Not needed",
};

/** What the reviewer gets for each kind of entry, in the Result column. */
const EVIDENCE = {
  video: "video",
  screenshots: "screenshots",
  benchmark: "benchmark",
  regression: "test, before and after",
  cli: "command output",
  api: "API response",
  migration: "migration output",
  build: "build output",
  test: "test run",
};

/** The label above the reason, by status. */
const REASON_LABEL = {
  PROVEN: "What it shows",
  MEASURED: "What it shows",
  FAILED: "What went wrong",
  "NOT-EVIDENCED": "Why it is not proven",
};

/** Escape text for a Markdown table cell. */
export function cell(s) {
  return String(s ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

/** Inline code that survives backticks inside the text. */
export function code(s) {
  const text = String(s ?? "");
  const runs = text.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A fenced code block whose fence is longer than any run of backticks inside. */
export function block(text, lang = "text") {
  const runs = String(text).match(/`{3,}/g) ?? [];
  const fence = "`".repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  return `${fence}${lang}\n${text}\n${fence}`;
}

function details(summary, body) {
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

function fmtValue(v, unit) {
  if (!Number.isFinite(v)) return "—";
  if (unit === "ms") {
    if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(v >= 10_000 ? 1 : 2)} s`;
    return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ms`;
  }
  const abs = Math.abs(v);
  const n = abs >= 1000 ? v.toFixed(0) : abs >= 10 ? v.toFixed(1) : v.toFixed(3);
  return unit ? `${n} ${unit}` : n;
}

function fmtPct(p) {
  if (!Number.isFinite(p)) return "—";
  return `${p >= 0 ? "+" : "−"}${Math.abs(p).toFixed(1)}%`;
}

function staleNote(entry, currentHead, root) {
  if (!currentHead || entry.head === currentHead) return null;
  const changed = filesChangedBetween(entry.head, currentHead, entry.files, root);
  const from = `This evidence is from an older commit (${code(shortSha(entry.head))}).`;
  if (changed === null) return `${from} The history changed after it.`;
  if (entry.files?.length && changed.length === 0) return null; // later commits did not touch what it proves
  if (entry.files?.length) {
    const n = changed.length;
    return `${from} Later commits changed ${n} of the ${entry.files.length === 1 ? "file" : "files"} it covers.`;
  }
  if (changed.length === 0) return null; // later commits changed nothing
  return `${from} It was recorded before the latest commits.`;
}

/** The verdict: one bold sentence about the most important result, then the other counts. */
export function verdict(statuses) {
  const total = statuses.length;
  const count = (st) => statuses.filter((x) => x === st).length;
  if (count("PROVEN") === total) {
    return total === 1 ? "**The claim is proven.**" : total === 2 ? "**Both claims are proven.**" : `**All ${total} claims are proven.**`;
  }
  const claims = (n) => `${n} ${n === 1 ? "claim" : "claims"}`;
  const isAre = (n) => (n === 1 ? "is" : "are");
  const parts = [];
  const failed = count("FAILED");
  const notProven = count("NOT-EVIDENCED");
  const proven = count("PROVEN");
  const measured = count("MEASURED");
  const skipped = count("SKIPPED");
  if (failed) parts.push(`${claims(failed)} failed.`);
  if (notProven) parts.push(`${claims(notProven)} ${isAre(notProven)} not proven.`);
  if (proven) parts.push(`${claims(proven)} ${isAre(proven)} proven.`);
  if (measured) parts.push(`${claims(measured)} ${isAre(measured)} measured, with no goal to pass or fail.`);
  if (skipped) parts.push(`${claims(skipped)} ${skipped === 1 ? "needs" : "need"} no evidence.`);
  return [`**${parts[0]}**`, ...parts.slice(1)].join(" ");
}

/** A reason as a paragraph, or as numbered steps when it has more than one line. */
function reasonBlock(entry) {
  const reason = String(entry.reason ?? "").trim();
  if (!reason) return [];
  const label = REASON_LABEL[entry.status];
  const lines = reason.split(/\n+/).map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s+/, "").trim()).filter(Boolean);
  if (lines.length > 1) return [label ? `**${label}**` : "", "", ...lines.map((l, i) => `${i + 1}. ${l}`)].filter((x, i) => i > 0 || x);
  return [label ? `**${label}:** ${lines[0]}` : lines[0]];
}

/**
 * Render the manifest as a GitHub-flavored Markdown section.
 * Media are referenced as ./<name> so `gh --attach` rewrites them to uploaded
 * URLs. Returns { markdown, attachments: [{ src, name }], statuses }.
 */
export function renderManifest(manifest, { root, currentHead, maxTranscriptLines = 200, compact = false } = {}) {
  const attachments = [];
  const attach = (src) => {
    const name = `${attachments.length + 1}-${path.basename(src).replace(/[^A-Za-z0-9._-]/g, "_")}`;
    attachments.push({ src, name });
    return `./${name}`;
  };
  const entries = manifest.entries ?? [];
  const statuses = entries.map((e) => e.status);
  const head = currentHead ?? manifest.head;
  const lines = [];
  lines.push(`<!-- ${MARKER} head=${head} statuses=${statuses.join(",") || "none"} -->`);
  lines.push("## Evidence");
  lines.push("");

  if (entries.length === 0) {
    lines.push("_No evidence was recorded for this change._");
    return { markdown: lines.join("\n") + "\n", attachments, statuses };
  }

  if (entries.length === 1 && entries[0].kind === "none") {
    lines.push(`**No evidence is needed.** ${entries[0].reason || entries[0].claim}`);
    lines.push("");
    lines.push(`${FOOTER_START} ${code(shortSha(head))}. Made with evidence-kit.</sub>`);
    return { markdown: lines.join("\n") + "\n", attachments, statuses };
  }

  lines.push(verdict(statuses));
  lines.push("");
  lines.push("| | Claim | Result |");
  lines.push("|---|---|---|");
  entries.forEach((e, i) => {
    const what = EVIDENCE[e.kind];
    lines.push(`| ${i + 1} | ${cell(e.claim)} | ${RESULT[e.status] ?? e.status}${what ? ` · ${what}` : ""} |`);
  });

  entries.forEach((e, i) => {
    lines.push("");
    lines.push(`### ${i + 1}. ${String(e.claim).replace(/\.\s*$/, "")}`);
    const stale = staleNote(e, head, root);
    if (stale) {
      lines.push("");
      lines.push(`> ⚠️ ${stale}`);
    }
    const { shown, technical } = renderEntry(e, { attach, maxTranscriptLines, compact });
    if (shown.length) {
      lines.push("");
      lines.push(...shown);
    }
    const reason = reasonBlock(e);
    if (reason.length) {
      lines.push("");
      lines.push(...reason);
    }
    if (e.notes) {
      lines.push("");
      lines.push(`**Note:** ${e.notes}`);
    }
    if (e.rerun) technical.unshift(`To run it again: ${code(mask(e.rerun).text)}`, "");
    while (technical.length && technical[technical.length - 1] === "") technical.pop();
    if (technical.length) {
      lines.push("");
      lines.push(details("Technical details", technical.join("\n")));
    }
  });

  lines.push("");
  const base = manifest.base?.sha ? `, compared with ${code(manifest.base.ref ?? "base")} at ${code(shortSha(manifest.base.sha))}` : "";
  lines.push(`${FOOTER_START} ${code(shortSha(head))}${base}. Made with evidence-kit.</sub>`);
  let markdown = lines.join("\n") + "\n";

  if (markdown.length > GITHUB_BODY_LIMIT && !compact) {
    return renderManifest(manifest, { root, currentHead, maxTranscriptLines: 30, compact: true });
  }
  if (markdown.length > GITHUB_BODY_LIMIT) {
    markdown = markdown.slice(0, GITHUB_BODY_LIMIT - 200) + "\n\n_…truncated to fit GitHub's comment limit. Full evidence is in the run's artifacts._\n";
  }
  return { markdown, attachments, statuses };
}

function transcriptBlock(output, maxLines) {
  if (!String(output ?? "").trim()) return "The command printed nothing.";
  const all = String(output ?? "").split("\n");
  const shown = all.length > maxLines ? [...all.slice(0, maxLines), `… [${all.length - maxLines} more lines]`] : all;
  const text = shown.join("\n");
  return all.length > 20 ? details(`Output (${all.length} lines)`, block(text)) : block(text);
}

/**
 * One entry, split into what the reviewer sees and what goes into the collapsed
 * "Technical details": { shown: [...lines], technical: [...lines] }.
 */
function renderEntry(e, { attach, maxTranscriptLines, compact }) {
  const d = e.data ?? {};
  const shown = [];
  const technical = [];
  switch (e.kind) {
    case "video": {
      for (const m of e.media ?? []) {
        shown.push(`![](${attach(m.path)})`);
        shown.push("");
      }
      if (d.flow) technical.push(`Recorded headless from ${code(d.flow)}${d.url ? ` at ${code(d.url)}` : ""}.`);
      break;
    }
    case "screenshots": {
      const media = e.media ?? [];
      const hasRoles = media.some((m) => m.role);
      if (hasRoles) {
        const screens = [...new Set(media.map((m) => m.screen || "Screen"))];
        shown.push("| Screen | Before | After |");
        shown.push("|---|---|---|");
        for (const s of screens) {
          const pick = (role) => media.find((m) => (m.screen || "Screen") === s && m.role === role);
          const img = (m) => (m ? `![${cell(`${s} ${m.role}`)}](${attach(m.path)})` : "—");
          shown.push(`| ${cell(s)} | ${img(pick("before"))} | ${img(pick("after"))} |`);
        }
      } else if (media.some((m) => m.width)) {
        const widths = [...new Set(media.map((m) => m.width).filter(Boolean))].sort((a, b) => a - b);
        const screens = [...new Set(media.map((m) => m.screen || "Screen"))];
        shown.push(`| Screen | ${widths.map((w) => `${w} px wide`).join(" | ")} |`);
        shown.push(`|---|${widths.map(() => "---").join("|")}|`);
        for (const s of screens) {
          const cells = widths.map((w) => {
            const m = media.find((x) => (x.screen || "Screen") === s && x.width === w);
            return m ? `![${cell(`${s} at ${w}px`)}](${attach(m.path)})` : "—";
          });
          shown.push(`| ${cell(s)} | ${cells.join(" | ")} |`);
        }
      } else {
        for (const m of media) {
          shown.push(`![${cell(m.alt || m.screen || e.claim)}](${attach(m.path)})`);
          shown.push("");
        }
      }
      while (shown.length && shown[shown.length - 1] === "") shown.pop();
      break;
    }
    case "benchmark": {
      const u = d.unit;
      const what = d.mode === "time" ? "time" : u || "value";
      const delta = (a, b) => (Number.isFinite(a) && a !== 0 ? ((b - a) / Math.abs(a)) * 100 : NaN);
      shown.push(`| | Base branch | This pull request | Change |`);
      shown.push("|---|---|---|---|");
      shown.push(`| Median ${what} | ${fmtValue(d.base?.median, u)} | ${fmtValue(d.head?.median, u)} | ${fmtPct(delta(d.base?.median, d.head?.median))} |`);

      technical.push(
        `${d.runs} runs on each side, after ${d.warmup} warm-up ${d.warmup === 1 ? "run" : "runs"}. The runs alternate between the two sides. ${d.mode === "time" ? "It measures wall time." : `It reads the ${what} that the command prints.`}`,
      );
      technical.push("");
      technical.push(`| | base ${code(shortSha(d.base?.sha))} | this PR ${code(shortSha(d.head?.sha))} | Δ |`);
      technical.push("|---|---|---|---|");
      for (const k of ["median", "mean", "p95", "min", "max"]) {
        technical.push(`| ${k} | ${fmtValue(d.base?.[k], u)} | ${fmtValue(d.head?.[k], u)} | ${fmtPct(delta(d.base?.[k], d.head?.[k]))} |`);
      }
      technical.push(`| stddev | ${fmtValue(d.base?.stddev, u)} | ${fmtValue(d.head?.stddev, u)} | |`);
      technical.push("");
      const expect = d.expect ? `expected ${d.expect === "same" ? `within ±${d.min_change}%` : `${d.expect} by ≥${d.min_change}%`}` : "no expectation set";
      technical.push(`Mann–Whitney U p = ${Number.isFinite(d.p_value) ? d.p_value.toFixed(4) : "—"} · ${expect} · ${d.machine?.platform}/${d.machine?.arch}${d.machine?.ci ? " (CI)" : ""}`);
      if (!compact) {
        const cmd = [`$ ${d.command}`];
        if (d.setup) cmd.unshift(`# setup in each worktree: ${d.setup}`);
        const samples = `base: ${(d.base?.samples ?? []).map((x) => fmtValue(x, u)).join(", ")}\nhead: ${(d.head?.samples ?? []).map((x) => fmtValue(x, u)).join(", ")}`;
        technical.push("");
        technical.push(block(`${cmd.join("\n")}\n\n${samples}`));
      }
      break;
    }
    case "regression": {
      const okBase = d.base?.exit !== 0;
      const okHead = d.head?.exit === 0;
      shown.push(`| | The new test |`);
      shown.push("|---|---|");
      shown.push(`| Base branch | ${okBase ? "Fails, as expected" : "Passes, so the bug did not show"} |`);
      shown.push(`| This pull request | ${okHead ? "Passes" : "Fails"} |`);

      technical.push(`- Tests: ${(d.test_files ?? []).map(code).join(", ")}`);
      if (d.command) technical.push(`- Command: ${code(mask(d.command).text)}`);
      technical.push(`- Base branch: ${code(shortSha(d.base?.sha))}, exit code ${d.base?.exit}`);
      technical.push(`- This pull request: ${code(shortSha(d.head?.sha))}, exit code ${d.head?.exit}`);
      if (!compact) {
        technical.push("");
        technical.push("Base branch output (end):");
        technical.push("");
        technical.push(block(d.base?.output ?? ""));
        technical.push("");
        technical.push("This pull request output (end):");
        technical.push("");
        technical.push(block(d.head?.output ?? ""));
      }
      break;
    }
    case "cli":
    case "api":
    case "migration":
    case "build":
    case "test": {
      for (const m of e.media ?? []) {
        shown.push(isVideo(m.path) ? `![](${attach(m.path)})` : `![${cell(m.alt || e.claim)}](${attach(m.path)})`);
        shown.push("");
      }
      while (shown.length && shown[shown.length - 1] === "") shown.pop();
      if (d.command) technical.push(block(`$ ${mask(d.command).text}`, "console"));
      if (d.output !== undefined) {
        technical.push("");
        technical.push(transcriptBlock(d.output, compact ? Math.min(30, maxTranscriptLines) : maxTranscriptLines));
      }
      const meta = [`exit code ${d.exit}`];
      if (Number.isFinite(d.ms)) meta.push(fmtValue(d.ms, "ms"));
      if (d.expect_output) meta.push(`expected output ${code(`/${d.expect_output}/`)}`);
      if (d.masked) meta.push(`${d.masked} secret(s) masked`);
      if (d.truncated) meta.push(`trimmed from ${d.lines} lines`);
      technical.push("");
      technical.push(meta.join(" · "));
      break;
    }
    case "none":
      break;
    default:
      break;
  }
  while (shown.length && shown[shown.length - 1] === "") shown.pop();
  return { shown, technical };
}

/** Parse the hidden marker back out of a comment or PR body. */
export function parseMarker(text) {
  const m = String(text ?? "").match(/<!--\s*evidence-kit:v1\s+head=([0-9a-f]{7,40})\s+statuses=([A-Z,-]*)\s*-->/);
  if (!m) return null;
  return { head: m[1], statuses: m[2] && m[2] !== "none" ? m[2].split(",") : [] };
}
