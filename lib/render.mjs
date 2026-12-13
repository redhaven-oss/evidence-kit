import path from "node:path";
import { filesChangedBetween, shortSha } from "./git.mjs";
import { mask } from "./mask.mjs";
import { isVideo } from "./media.mjs";

export const MARKER = "evidence-kit:v1";
const GITHUB_BODY_LIMIT = 65_000;

const BADGE = {
  PROVEN: "✅ PROVEN",
  FAILED: "❌ FAILED",
  "NOT-EVIDENCED": "⚠️ NOT-EVIDENCED",
  MEASURED: "📏 MEASURED",
  SKIPPED: "⏭️ SKIPPED",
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
  if (changed === null) return `Taken at ${code(shortSha(entry.head))}; history was rewritten since.`;
  if (entry.files?.length && changed.length === 0) return null; // later commits did not touch what it proves
  if (entry.files?.length) return `Taken at ${code(shortSha(entry.head))}; later commits changed ${changed.length} of the files it covers.`;
  if (changed.length === 0) return null; // later commits changed nothing
  return `Taken at ${code(shortSha(entry.head))}, before the latest commits.`;
}

function defaultRerun(entry) {
  const d = entry.data ?? {};
  const cmd = entry.rerun || d.command || "";
  return cmd ? mask(cmd).text : "";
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
    lines.push(`No evidence needed: ${entries[0].reason || entries[0].claim}`);
    lines.push("");
    lines.push(`<sub>evidence-kit · ${code(shortSha(head))}</sub>`);
    return { markdown: lines.join("\n") + "\n", attachments, statuses };
  }

  lines.push("| # | Claim | Status | Why | Re-run |");
  lines.push("|---|---|---|---|---|");
  entries.forEach((e, i) => {
    const rerun = defaultRerun(e);
    lines.push(`| ${i + 1} | ${cell(e.claim)} | ${BADGE[e.status] ?? e.status} | ${cell(e.reason)} | ${rerun ? cell(code(rerun)) : ""} |`);
  });

  entries.forEach((e, i) => {
    lines.push("");
    lines.push(`### ${i + 1}. ${e.claim}`);
    const stale = staleNote(e, head, root);
    if (stale) {
      lines.push("");
      lines.push(`<sub>${stale}</sub>`);
    }
    lines.push("");
    lines.push(...renderEntry(e, { attach, maxTranscriptLines, compact }));
  });

  lines.push("");
  const base = manifest.base?.sha ? ` against ${code(manifest.base.ref ?? "base")} ${code(shortSha(manifest.base.sha))}` : "";
  lines.push(`<sub>evidence-kit · head ${code(shortSha(head))}${base}</sub>`);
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
  const all = String(output ?? "").split("\n");
  const shown = all.length > maxLines ? [...all.slice(0, maxLines), `… [${all.length - maxLines} more lines]`] : all;
  const text = shown.join("\n");
  return all.length > 20 ? details(`Output (${all.length} lines)`, block(text)) : block(text);
}

function renderEntry(e, { attach, maxTranscriptLines, compact }) {
  const d = e.data ?? {};
  const out = [];
  switch (e.kind) {
    case "video": {
      for (const m of e.media ?? []) {
        out.push(`![](${attach(m.path)})`);
        out.push("");
      }
      if (d.flow) out.push(`<sub>Recorded headless from ${code(d.flow)}${d.url ? ` against ${code(d.url)}` : ""}.</sub>`);
      break;
    }
    case "screenshots": {
      const media = e.media ?? [];
      const hasRoles = media.some((m) => m.role);
      if (hasRoles) {
        const screens = [...new Set(media.map((m) => m.screen || "Screen"))];
        out.push("| Screen | Before | After |");
        out.push("|---|---|---|");
        for (const s of screens) {
          const pick = (role) => media.find((m) => (m.screen || "Screen") === s && m.role === role);
          const img = (m) => (m ? `![${cell(`${s} ${m.role}`)}](${attach(m.path)})` : "—");
          out.push(`| ${cell(s)} | ${img(pick("before"))} | ${img(pick("after"))} |`);
        }
      } else if (media.some((m) => m.width)) {
        const widths = [...new Set(media.map((m) => m.width).filter(Boolean))].sort((a, b) => a - b);
        const screens = [...new Set(media.map((m) => m.screen || "Screen"))];
        out.push(`| Screen | ${widths.map((w) => `${w}px`).join(" | ")} |`);
        out.push(`|---|${widths.map(() => "---").join("|")}|`);
        for (const s of screens) {
          const cells = widths.map((w) => {
            const m = media.find((x) => (x.screen || "Screen") === s && x.width === w);
            return m ? `![${cell(`${s} at ${w}px`)}](${attach(m.path)})` : "—";
          });
          out.push(`| ${cell(s)} | ${cells.join(" | ")} |`);
        }
      } else {
        for (const m of media) {
          out.push(`![${cell(m.alt || m.screen || e.claim)}](${attach(m.path)})`);
          out.push("");
        }
      }
      break;
    }
    case "benchmark": {
      const u = d.unit;
      const label = d.mode === "time" ? "wall time" : u || "value";
      out.push(`${d.runs} runs per side after ${d.warmup} warm-up, interleaved; ${label}${d.mode === "time" ? "" : " as printed by the command"}.`);
      out.push("");
      out.push(`| | base ${code(shortSha(d.base?.sha))} | this PR ${code(shortSha(d.head?.sha))} | Δ |`);
      out.push("|---|---|---|---|");
      for (const [k, name] of [
        ["median", "median"],
        ["mean", "mean"],
        ["p95", "p95"],
        ["min", "min"],
        ["max", "max"],
      ]) {
        const a = d.base?.[k];
        const b = d.head?.[k];
        const delta = Number.isFinite(a) && a !== 0 ? ((b - a) / Math.abs(a)) * 100 : NaN;
        out.push(`| ${name} | ${fmtValue(a, u)} | ${fmtValue(b, u)} | ${fmtPct(delta)} |`);
      }
      out.push(`| stddev | ${fmtValue(d.base?.stddev, u)} | ${fmtValue(d.head?.stddev, u)} | |`);
      out.push("");
      const expect = d.expect ? `expected ${d.expect === "same" ? `within ±${d.min_change}%` : `${d.expect} by ≥${d.min_change}%`}` : "no expectation set";
      out.push(`<sub>Mann–Whitney U p = ${Number.isFinite(d.p_value) ? d.p_value.toFixed(4) : "—"} · ${expect} · ${d.machine?.platform}/${d.machine?.arch}${d.machine?.ci ? " (CI)" : ""}</sub>`);
      if (!compact) {
        const cmd = [`$ ${d.command}`];
        if (d.setup) cmd.unshift(`# setup in each worktree: ${d.setup}`);
        const samples = `base: ${(d.base?.samples ?? []).map((x) => fmtValue(x, u)).join(", ")}\nhead: ${(d.head?.samples ?? []).map((x) => fmtValue(x, u)).join(", ")}`;
        out.push("");
        out.push(details("Command and raw samples", block(`${cmd.join("\n")}\n\n${samples}`)));
      }
      break;
    }
    case "regression": {
      const okBase = d.base?.exit !== 0;
      const okHead = d.head?.exit === 0;
      out.push(`| | commit | result |`);
      out.push("|---|---|---|");
      out.push(`| base | ${code(shortSha(d.base?.sha))} | ${okBase ? "fails as expected" : "passes (bug not reproduced)"} (exit ${d.base?.exit}) |`);
      out.push(`| this PR | ${code(shortSha(d.head?.sha))} | ${okHead ? "passes" : "fails"} (exit ${d.head?.exit}) |`);
      out.push("");
      out.push(`Tests: ${(d.test_files ?? []).map(code).join(", ")}`);
      if (!compact) {
        out.push("");
        out.push(details("Base output (tail)", block(d.base?.output ?? "")));
        out.push("");
        out.push(details("This PR output (tail)", block(d.head?.output ?? "")));
      }
      break;
    }
    case "cli":
    case "api":
    case "migration":
    case "build":
    case "test": {
      if (d.command) out.push(block(`$ ${mask(d.command).text}`, "console"));
      if (d.output !== undefined) {
        out.push("");
        out.push(transcriptBlock(d.output, compact ? Math.min(30, maxTranscriptLines) : maxTranscriptLines));
      }
      const meta = [`exit ${d.exit}`];
      if (Number.isFinite(d.ms)) meta.push(fmtValue(d.ms, "ms"));
      if (d.masked) meta.push(`${d.masked} secret(s) masked`);
      if (d.truncated) meta.push(`trimmed from ${d.lines} lines`);
      out.push("");
      out.push(`<sub>${meta.join(" · ")}</sub>`);
      for (const m of e.media ?? []) {
        out.push("");
        out.push(isVideo(m.path) ? `![](${attach(m.path)})` : `![${cell(m.alt || e.claim)}](${attach(m.path)})`);
      }
      break;
    }
    case "none":
      out.push(e.reason || "No evidence needed.");
      break;
    default:
      out.push(e.reason || "");
  }
  if (e.notes) {
    out.push("");
    out.push(e.notes);
  }
  return out;
}

/** Parse the hidden marker back out of a comment or PR body. */
export function parseMarker(text) {
  const m = String(text ?? "").match(/<!--\s*evidence-kit:v1\s+head=([0-9a-f]{7,40})\s+statuses=([A-Z,-]*)\s*-->/);
  if (!m) return null;
  return { head: m[1], statuses: m[2] && m[2] !== "none" ? m[2].split(",") : [] };
}
