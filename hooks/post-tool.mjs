// After `gh pr create` or `git push`, remind the agent to record, post or refresh evidence.
// This only informs. There is no hook before `gh pr create`: a note on a command that may run
// reaches the agent with its result, so only a block could act earlier, and evidence-kit never blocks.
import { shortSha } from "../lib/git.mjs";
import { CLI, emit, evidenceState, isFresh, isPrCreate, isPush, readInput } from "./lib.mjs";

const input = await readInput();
const command = input.tool_input?.command ?? "";
if (input.tool_name !== "Bash") process.exit(0);
const created = isPrCreate(command);
const pushed = isPush(command);
if (!created && !pushed) process.exit(0);

const state = evidenceState(input.cwd ?? process.cwd());
if (!state || (!state.optedIn && !state.manifest)) process.exit(0);

const entries = state.manifest?.entries ?? [];
const stale = entries.filter((e) => !isFresh(e, state.head, state.root)).map((e) => e.id);
const unreviewed = entries
  .filter((e) => ["video", "screenshots"].includes(e.kind) && e.status === "NOT-EVIDENCED" && /not reviewed|review the/.test(e.reason ?? ""))
  .map((e) => e.id);

let note;
if (created && !entries.length) {
  note = `The PR is open, but this branch has no evidence, so reviewers see none. If the change can be shown to work, follow the evidence-kit:prove-pr skill (start with \`${CLI} classify\`), then run \`${CLI} post\`. If it needs no evidence, run \`${CLI} none --reason "<why>"\` and post that. If you cannot prove something here, say so in the evidence; never invent proof.`;
} else if (created && stale.length) {
  note = `The PR is open, but later commits changed what ${stale.join(", ")} cover${stale.length === 1 ? "s" : ""}. Re-record (follow evidence-kit:prove-pr), then run \`${CLI} post\`.`;
} else if (created && unreviewed.length) {
  note = `The PR is open, but nobody has reviewed ${unreviewed.join(", ")}. Look at the preview frames, run \`${CLI} set <id> --status …\`, then \`${CLI} post\`.`;
} else if (created) {
  note = `The PR is open. Publish its evidence now with \`${CLI} post\` (it posts the "Evidence" pull request artifact, or a comment when the repo has no artifacts, with videos and screenshots inline, and replaces any earlier evidence).`;
} else if (stale.length) {
  note = `You pushed ${shortSha(state.head)}; the new commits changed what ${stale.join(", ")} cover. If the PR is open, re-record those (follow evidence-kit:prove-pr) and run \`${CLI} post\` so the PR shows current evidence.`;
} else if (state.manifest) {
  note = `If this branch has an open PR, run \`${CLI} post\` so the PR shows the evidence for ${shortSha(state.head)}.`;
}
if (!note) process.exit(0);

emit({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `evidence-kit: ${note}` } });
