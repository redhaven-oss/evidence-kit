// The evidence as one HTML file that opens offline: media are embedded, and nothing loads from a
// network. It converts the Markdown report, so the wording and the masking are the same.
import fs from "node:fs";
import path from "node:path";
import { isVideo } from "./media.mjs";
import { CONTENT_TYPES } from "./post.mjs";
import { code, renderManifest } from "./render.mjs";

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Recorded text with every character that could be Markdown or HTML as an entity, so that it only shows. */
const literal = (s) => String(s ?? "").replace(/[!-/:-@[-`{-~]/g, (c) => `&#${c.charCodeAt(0)};`);

function embed({ src, name }, alt) {
  if (!fs.existsSync(src)) throw new Error(`Media file is missing: ${src}`);
  const type = CONTENT_TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";
  const data = `data:${type};base64,${fs.readFileSync(src).toString("base64")}`;
  return isVideo(name) ? `<video controls src="${data}"></video>` : `<img alt="${alt}" src="${data}">`;
}

/** Text outside code: only entities from `literal` pass; everything else is escaped. */
const plain = (s) => escapeHtml(s).replace(/&amp;(#\d+;)/g, "&$1");

function inline(s, media) {
  // The items repeat in threes: text, the backticks of a code span, the code.
  const parts = s.split(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/);
  let out = "";
  for (let i = 0; i < parts.length; i += 3) {
    out += plain(parts[i])
      .replace(/!\[([^\]]*)\]\(\.\/([^)]+)\)/g, (all, alt, name) => (media.has(name) ? embed(media.get(name), alt) : all))
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/^_(.+)_$/, "<em>$1</em>");
    if (i + 2 < parts.length) out += `<code>${escapeHtml(parts[i + 2].replace(/^ (.*[^ ].*) $/s, "$1"))}</code>`;
  }
  return out;
}

/** The cells of a table row, with the escapes of `cell` in render.mjs undone. */
function cells(line) {
  const out = line.match(/(?:\\[\s\S]|[^|\\])*(?=\|)/g) ?? [];
  return out
    .filter((c, i) => i > 0 && c !== "")
    .map((c) => c.trim().replace(/(\\+)\|/g, (_, slashes) => `${"\\".repeat((slashes.length - 1) / 2)}|`));
}

/** Convert the Markdown that render.mjs writes. It is not a general Markdown converter. */
function convert(lines, media) {
  const out = [];
  let i = 0;
  const take = (re) => {
    const from = i;
    while (i < lines.length && re.test(lines[i])) i++;
    return lines.slice(from, i);
  };
  const row = (line, tag) => `<tr>${cells(line).map((c) => `<${tag}>${inline(c, media)}</${tag}>`).join("")}</tr>`;
  const list = (tag, items) => out.push(`<${tag}>${items.map((l) => `<li>${inline(l.replace(/^(-|\d+\.) /, ""), media)}</li>`).join("\n")}</${tag}>`);
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^(`{3,})\w*$/)?.[1];
    if (fence) {
      const end = lines.indexOf(fence, i + 1);
      out.push(`<pre><code>${escapeHtml(lines.slice(i + 1, end).join("\n"))}</code></pre>`);
      i = end + 1;
    } else if (/^\s*$|^<!-- .* -->$/.test(line)) i++;
    else if (line.startsWith("|")) {
      const [head, , ...rows] = take(/^\|/);
      out.push(`<div class="table"><table><thead>${row(head, "th")}</thead><tbody>${rows.map((r) => row(r, "td")).join("\n")}</tbody></table></div>`);
    } else if (line.startsWith(">")) out.push(`<blockquote>${convert(take(/^>/).map((l) => l.replace(/^> ?/, "")), media)}</blockquote>`);
    else if (/^- /.test(line)) list("ul", take(/^- /));
    else if (/^\d+\. /.test(line)) list("ol", take(/^\d+\. /));
    else {
      i++;
      const [, hashes, title] = line.match(/^(##+) (.*)$/) ?? [];
      const summary = line.match(/^<details><summary>(.*)<\/summary>$/)?.[1];
      const footer = line.match(/^<sub>(.*)<\/sub>$/)?.[1];
      if (hashes) out.push(`<h${hashes.length - 1}>${inline(title, media)}</h${hashes.length - 1}>`);
      else if (summary) out.push(`<details><summary>${inline(summary, media)}</summary>`);
      else if (line === "</details>") out.push(line);
      else if (footer) out.push(`<footer>${inline(footer, media)}</footer>`);
      else out.push(`<p>${inline(line, media)}</p>`);
    }
  }
  return out.join("\n");
}

const CSS = `:root{color-scheme:light dark}
body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;overflow-wrap:anywhere}
h2{margin-top:2.5rem;padding-top:1rem;border-top:1px solid #8886}
.table{overflow-x:auto}table{border-collapse:collapse}th,td{border:1px solid #8886;padding:.4rem .7rem;text-align:left;vertical-align:top}
code{font:.875em ui-monospace,monospace;background:#8882;padding:.1em .3em;border-radius:4px}
pre{background:#8882;padding:1rem;border-radius:6px;overflow-x:auto}pre code{background:none;padding:0}
blockquote{margin:1rem 0;padding:0 1rem;border-left:4px solid #b80}
details{margin:1rem 0}summary{cursor:pointer}img,video{max-width:100%;height:auto}footer{margin-top:3rem;font-size:.875rem}`;

/** The whole report as an HTML document. Returns { html, embedded }. */
export function renderHtml(manifest, { root, currentHead }) {
  const { markdown, attachments } = renderManifest(manifest, { root, currentHead, maxTranscriptLines: Infinity, full: true, text: literal });
  const { base, results } = manifest;
  const commits = [
    ["Evidence", currentHead],
    ["Base branch", base?.sha],
    ["Test results, this pull request", results?.head?.commit],
    ["Test results, base branch", results?.base?.commit],
  ].filter(([, sha]) => sha);
  const table = ["", "### Commits", "", "| | Commit |", "|---|---|", ...commits.map(([what, sha]) => `| ${what} | ${code(sha)} |`)];
  const body = convert([...markdown.trimEnd().split("\n"), ...table], new Map(attachments.map((a) => [a.name, a])));
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evidence for ${escapeHtml(String(manifest.branch ?? "this change"))}</title>
<style>${CSS}</style>
</head>
<body>
${body}
</body>
</html>
`;
  return { html, embedded: attachments.length };
}
