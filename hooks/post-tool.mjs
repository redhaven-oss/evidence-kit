// After `gh pr create` or `git push`, remind the agent to post or refresh evidence.
import { CLI, emit, evidenceState, isFresh, isPrCreate, isPush, readInput } from "./lib.mjs";

const input = await readInput();
const command = input.tool_input?.command ?? "";
if (input.tool_name !== "Bash") process.exit(0);
const created = isPrCreate(command);
const pushed = isPush(command);
if (!created && !pushed) process.exit(0);

const state = evidenceState(input.cwd ?? process.cwd());
if (!state || (!state.optedIn && !state.manifest)) process.exit(0);

let note = null;
if (created) {
  note = `The PR is open. Publish its evidence now with \`${CLI} post\` (it posts the "Evidence" pull request artifact, or a comment when the repo has no artifacts, with videos and screenshots inline, and replaces any earlier evidence).`;
} else if (state.manifest && state.manifest.entries.some((e) => !isFresh(e, state.head, state.root))) {
  const stale = state.manifest.entries.filter((e) => !isFresh(e, state.head, state.root)).map((e) => e.id);
  note = `You pushed ${state.head.slice(0, 7)}; the new commits changed what ${stale.join(", ")} cover. If the PR is open, re-record those (follow evidence-kit:prove-pr) and run \`${CLI} post\` so the evidence gate sees current evidence.`;
} else if (state.manifest) {
  note = `If this branch has an open PR, run \`${CLI} post\` so the PR shows the evidence for ${state.head.slice(0, 7)}.`;
}
if (!note) process.exit(0);

emit({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `evidence-kit: ${note}` } });
