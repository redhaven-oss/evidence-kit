#!/usr/bin/env node
// A fake `gh` for tests. State lives in the JSON file at $GH_SHIM_STATE.
// GH_SHIM_MODE=rewrite (default) rewrites ./name references like gh does;
// GH_SHIM_MODE=append appends uploaded URLs instead, to exercise healing.
// GH_SHIM_STATUS_FAIL=1 makes writing a commit status fail.
// GH_SHIM_ARTIFACTS=on accepts pull request artifacts; otherwise the API answers
// 404 for them, like a repo without the feature.
// GH_SHIM_ARTIFACT_PUT=422 makes writing an artifact fail with that status.
import fs from "node:fs";

const file = process.env.GH_SHIM_STATE ?? "";
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 2));
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
state.calls.push(args);

function upload(body) {
  const mode = process.env.GH_SHIM_MODE ?? "rewrite";
  let out = body;
  for (const p of all("--attach")) {
    const name = p.split("/").pop();
    const url = `https://github.com/user-attachments/assets/${String(++state.uploads).padStart(8, "0")}-aaaa-bbbb-cccc-000000000000`;
    if (mode === "rewrite" && out.includes(`./${name}`)) out = out.split(`./${name}`).join(url);
    else out += `\n${url}\n`;
  }
  return out;
}

const [a0, a1] = args;
const repoPath = args.find((x) => x.startsWith("repos/")) ?? "";
if (a0 === "--version") {
  console.log(`gh version ${process.env.GH_SHIM_VERSION ?? "2.99.1"} (2026-09-01)`);
} else if (a0 === "auth") {
  console.log("Logged in");
} else if (a0 === "repo" && a1 === "view") {
  console.log("o/r");
} else if (a0 === "pr" && a1 === "view") {
  if (args.includes("body")) console.log(state.pr.body);
  else console.log(JSON.stringify({ number: state.pr.number, headRefOid: state.pr.head, url: "https://github.com/o/r/pull/1" }));
} else if (a0 === "pr" && a1 === "comment") {
  const body = upload(fs.readFileSync(flag("--body-file") ?? "", "utf8"));
  const id = ++state.nextId;
  state.comments.push({ id, login: "bot", body, created_at: new Date(Date.now() + id).toISOString() });
  save();
  console.log(`https://github.com/o/r/pull/1#issuecomment-${id}`);
  process.exit(0);
} else if (a0 === "pr" && a1 === "edit") {
  state.pr.body = upload(fs.readFileSync(flag("--body-file") ?? "", "utf8"));
} else if (a0 === "api" && args[3]?.startsWith("https://uploads.github.com/user-attachments/assets?")) {
  const name = new URL(args[3]).searchParams.get("name");
  if (process.env.GH_SHIM_UPLOAD === "fail") {
    save();
    console.error("gh: Request bodies must declare Content-Type: application/json. (HTTP 415)");
    process.exit(1);
  }
  state.uploads = (state.uploads ?? 0) + 1;
  state.uploaded = [...(state.uploaded ?? []), name];
  console.log(`https://github.com/user-attachments/assets/${String(state.uploads).padStart(8, "0")}-aaaa-bbbb-cccc-000000000000`);
} else if (a0 === "api" && /\/artifacts/.test(repoPath)) {
  const method = flag("-X") ?? "GET";
  state.artifacts ??= [];
  if (process.env.GH_SHIM_ARTIFACTS !== "on") {
    save();
    console.error("gh: Not Found (HTTP 404)");
    process.exit(1);
  }
  if (method === "PUT") {
    const fail = process.env.GH_SHIM_ARTIFACT_PUT;
    const input = JSON.parse(fs.readFileSync(flag("--input") ?? "", "utf8"));
    if (fail && !(fail === "422-commit" && !input.commit_oid)) {
      save();
      console.error(`gh: Validation Failed (HTTP ${fail.slice(0, 3)})`);
      process.exit(1);
    }
    const name = decodeURIComponent(repoPath.split("/").at(-1) ?? "");
    let art = state.artifacts.find((x) => x.name === name);
    if (!art) {
      art = { number: state.artifacts.length + 1, name };
      state.artifacts.push(art);
    }
    Object.assign(art, { body: input.body, commit_oid: input.commit_oid ?? null, updated_at: new Date(Date.now() + ++state.nextId).toISOString() });
    console.log(art.number);
  } else {
    for (const x of state.artifacts) console.log(JSON.stringify({ name: x.name, body: x.body, updated_at: x.updated_at }));
  }
} else if (a0 === "api") {
  const method = flag("-X") ?? "GET";
  const pathArg = args.find((x, i) => i > 0 && x.startsWith("repos/")) ?? args[1];
  if (pathArg === "user") console.log("bot");
  else if (pathArg === "repos/o/r") console.log("4242");
  else if (/issues\/\d+\/comments$/.test(pathArg)) {
    for (const c of state.comments) console.log(JSON.stringify({ id: c.id, login: c.login, body: c.body, html_url: `u#${c.id}`, created_at: c.created_at }));
  } else if (/issues\/comments\/(\d+)$/.test(pathArg)) {
    const id = Number(pathArg.split("/").at(-1));
    const c = state.comments.find((x) => x.id === id);
    if (method === "DELETE") state.comments = state.comments.filter((x) => x.id !== id);
    else if (method === "PATCH") c.body = fs.readFileSync((flag("-F") ?? "").replace(/^body=@/, ""), "utf8");
    else console.log(c.body);
  } else if (/pulls\/\d+$/.test(pathArg)) {
    console.log(JSON.stringify({ head: { sha: state.pr.head }, labels: state.pr.labels.map((name) => ({ name })), body: state.pr.body }));
  } else if (/statuses\//.test(pathArg)) {
    if (process.env.GH_SHIM_STATUS_FAIL) {
      console.error("HTTP 403: Resource not accessible by integration");
      process.exit(1);
    }
    state.statuses.push(Object.fromEntries(all("-f").map((kv) => kv.split(/=(.*)/s).slice(0, 2))));
  }
}
save();
