// Block `gh pr create` in opted-in repos until this branch has evidence for HEAD.
// Opt in by adding .evidence.json to the repo. Bypass once with
// EVIDENCE_KIT_SKIP=1 in the environment.
import { CLI, emit, evidenceState, isFresh, isPrCreate, readInput } from "./lib.mjs";

const input = await readInput();
const command = input.tool_input?.command ?? "";
if (input.tool_name !== "Bash" || !isPrCreate(command) || process.env.EVIDENCE_KIT_SKIP === "1") process.exit(0);

const state = evidenceState(input.cwd ?? process.cwd());
if (!state || !state.optedIn) process.exit(0);

const entries = state.manifest?.entries ?? [];
const stale = entries.filter((e) => !isFresh(e, state.head, state.root));
let problem = null;
if (!entries.length) problem = "this branch has no evidence yet";
else if (stale.length)
  problem = `commits since the evidence was recorded changed what ${stale.map((e) => e.id).join(", ")} cover${stale.length === 1 ? "s" : ""} (HEAD is now ${state.head.slice(0, 7)}); re-record ${stale.length === 1 ? "it" : "them"}`;
else {
  const unreviewed = entries.filter((e) => ["video", "screenshots"].includes(e.kind) && e.status === "NOT-EVIDENCED" && /not reviewed|review the/.test(e.reason ?? ""));
  if (unreviewed.length) problem = `media entr${unreviewed.length === 1 ? "y" : "ies"} ${unreviewed.map((e) => e.id).join(", ")} still need review (look at the preview frames, then \`${CLI} set <id> --status …\`)`;
}
if (!problem) process.exit(0);

emit({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason:
      `evidence-kit: not opening the PR yet because ${problem}. ` +
      `Follow the evidence-kit:prove-pr skill (start with \`${CLI} classify\`). ` +
      `If the change truly needs no evidence, run \`${CLI} none --reason "<why>"\`. ` +
      `After the PR exists, publish with \`${CLI} post\`.`,
  },
});
