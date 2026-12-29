# Writing the evidence

The person who reads the evidence is a reviewer. They know the product.
They have not read the code, and they may not read English as a first
language. Write so that they understand each claim in one read.

The rules below come from ASD-STE100 Simplified Technical English, which
aerospace manuals use for the same reason. evidence-kit uses the STE writing
rules, not the STE dictionary: product names, screen labels and technical
names that the reviewer knows are fine.

## What evidence-kit does for you

The evidence has layers, so you do not write the technical parts:

1. A verdict in bold, for example **2 claims are proven by a run.** The agent
   reviewed 1 claim.
2. A table with one row per claim and its result, then the test results for the
   whole branch.
3. One section per claim: the video, images or table, then **What it shows**,
   then your note.
4. **Technical details**, collapsed: commands, output, exit codes, patterns,
   p-values, file names and commits.

So keep your claims, reasons and notes free of the things in layer 4.

## The rules

1. **One fact in one sentence.** Do not join facts with "and", ";" or ",".
   Record two claims for two facts.
2. **Short sentences.** A claim has 20 words or fewer. A sentence in a reason
   or note has 25 words or fewer.
3. **Active voice.** "The filter shows archived projects", not "Archived
   projects are shown by the filter".
4. **Simple tenses.** Use the present tense for what the change does. Use the
   past tense for what happened in the recording.
5. **The same word for the same thing.** Use the label that the screen shows,
   in quotes: "Delete task", "Undo". Do not call it "the remove action" in the
   next sentence.
6. **Common words.** "Use", not "utilize". "Show", not "surface". "Start", not
   "kick off". No slang and no team jargon.
7. **Full sentences.** Keep the articles ("the", "a"). Do not write in
   telegraph style ("task gone after reload").
8. **Steps in a list.** For something that happens in order, give one step for
   each action, in order: `evidence-kit set <id> --reason 'Step 1.' --reason
   'Step 2.'` Each `--reason` becomes a numbered step.
9. **No technical details in claims and reasons.** No commands, exit codes,
   regular expressions, p-values or file paths. evidence-kit shows them under
   **Technical details**. For a CLI or API change, the command or route is the
   subject of the claim, so it can be in the claim.

`evidence-kit` warns about a long sentence, a claim with more than one fact, and
technical details in a claim or reason. The warnings do not stop you. Fix the
text with `evidence-kit set <id> --claim … --reason …`. If you change the claim of
a benchmark, regression check or transcript, the evidence shows the original
claim under **Technical details**.

"Proven" means that a run gave the result. evidence-kit does not use the word for
a video or image that only you reviewed. Do not use it there yourself.

## Each field

**Claim** (`--claim`): what is true after this change, as a stranger could
check it. Name the input and the result.

**Reason** (`--reason`, shown as "What it shows"): what a person can see in the
evidence. For a video or screenshots, say what happens on the screen. For a
FAILED or NOT-EVIDENCED claim, say what is wrong or missing.

**Note** (`--notes`): only what the reviewer must know to trust the evidence: a
decision you made, a limit, a re-run after a harness fix. One to three short
sentences.

## Example

Before:

> **Claim:** Choosing Delete task hides the task and shows an Undo message;
> Undo brings it back (still there after reload), and letting the message time
> out deletes it on the server (gone after reload).
>
> **Why:** Frames show: Send the renewal quote added; after Delete task it
> leaves the list (No due date 2→1) and the toast 'Deleted the task "Send the
> renewal quote" Undo ×' appears; after Undo it is back (highlighted) and still
> listed after reload.

After:

> **Claim:** You can undo "Delete task".
>
> **What it shows**
>
> 1. The user deletes the task "Send the renewal quote". The task goes away and
>    a message with "Undo" shows.
> 2. The user selects "Undo". The task comes back. It stays after a reload.
> 3. The user deletes the task again and waits. The message closes. After a
>    reload, the task is gone.

More examples:

| Not like this | Like this |
|---|---|
| Filters work. | Choosing "Archived" in the "Status" filter shows only archived projects. |
| exit 0, output matched /^id,name/ | The command printed a header row with the columns "id" and "name". |
| Perf improved significantly (p=0.002, median −41%). | Exporting 100,000 rows is 41% faster. |
| Re-rendered w/o captions since caption box occluded toast. | The captions were removed while the message shows, because they covered it. |
