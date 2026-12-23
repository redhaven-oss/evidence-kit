// Tell the agent where the evidence-kit CLI lives so skills can call it.
import { CLI, emit, evidenceState, readInput } from "./lib.mjs";

const input = await readInput();
const state = evidenceState(input.cwd ?? process.cwd());
const lines = [
  `<evidence-kit>`,
  `The evidence-kit CLI is: ${CLI}`,
  `Before opening or updating a pull request, follow the evidence-kit:prove-pr skill to record evidence, then post it with \`${CLI} post\`.`,
];
if (state?.optedIn) lines.push(`This repository has .evidence.json, so reviewers expect evidence on every PR here. Record it before you open the PR. Nothing blocks a PR without evidence, but its evidence status stays pending.`);
lines.push(`</evidence-kit>`);

emit({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } });
