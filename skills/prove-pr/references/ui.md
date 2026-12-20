# UI evidence: demo video and screenshots

Both run headless Chromium through Playwright, so they work on a CI runner or
in a cloud sandbox with no display. Video recording and rendering use
open-capture (pinned, fetched automatically on first use); screenshots use
Playwright alone.

## Start the app

Use `.evidence.json` → `app` if present: run `app.start` in the background with
`PORT` set, then poll `app.ready` (or `app.url`) until it answers. Use a bounded
wait loop, never a bare long `sleep`. Typical:

```bash
export PORT=3000
(PORT=$PORT npm run dev > /tmp/app.log 2>&1 &)
for i in $(seq 1 90); do curl -fsS "http://localhost:$PORT" >/dev/null && break; sleep 2; done
```

Log in with the fixture user from `app.credentials_file`. Read credentials
inside your flow script; never print them, never put them in a caption. If the
app needs a session, log in once in a small script, save it with
`await context.storageState({ path: ".evidence/auth.json" })`, and pass
`--storage-state .evidence/auth.json` to the recording.

If the app cannot start here (missing services, secrets you do not have), stop
and mark the UI claim NOT-EVIDENCED with the reason. Do not record a broken app
or an error page as evidence.

## Demo video

1. Write a flow module (copy `templates/ui-flow.mjs` from the evidence-kit
   plugin) to `.evidence/flows/<name>.mjs`. It exports
   `default async function (page, h)`. Rules:
   - Use real Playwright input (`click`, `fill`, `press`, `selectOption`).
     Synthetic `el.click()` inside `page.evaluate` is not recorded.
   - Prefer role and label locators. Wait for the result you are claiming
     (`await expect`-style waits via `locator.waitFor()`), so the video ends on
     it.
   - Captions: `h.caption("…")` before each step; ≤ 65 characters, plain ASCII,
     active voice, one action each ("Pick Archived in the Status filter.").
   - `await h.hold(1200)` after the key moment so a reviewer can see it.
   - `await h.redact(selector)` for any email, token, account id or name on
     screen, before it matters. Redactions last until the end of the video.
   - `await h.highlight(selector)` and `await h.zoom(selector, 1.5)` /
     `h.zoomOut()` to direct attention. Keep zoom gentle (1.3–2.0).
   - Aim for 6–20 seconds. Skip login and setup; start where the change is.
2. Record:

   ```bash
   evidence-kit ui record --flow .evidence/flows/filters.mjs \
     --url http://localhost:3000/projects \
     --claim "Choosing Archived in the Status filter shows only archived projects" \
     --files src/components/StatusFilter.tsx --name filters
   ```

   Options: `--viewport 1440x900` (default), `--storage-state FILE`,
   `--accent '#ef6b73'` for a bug repro or `'#58c98a'` for a verified fix,
   `--color-scheme dark`.
3. It renders an H.264 MP4 under the size limit (10 MB by default) and prints
   preview frames: the final frame, mid-caption frames, and redaction frames.
   **Open every preview image and look at it** (Read in Claude Code, `view_image` in Codex) and check:
   - the claimed result is on screen in the final frame;
   - captions are readable and match what happens;
   - no error toast, spinner stuck forever, or blank page;
   - redactions fully cover what they should.
4. Mark it, with one `--reason` for each step the frames show
   (`references/writing.md`):
   `evidence-kit set <id> --status PROVEN --reason 'The user selects "Archived" in the "Status" filter.' --reason 'Only the 3 archived projects show.'`
   If something is off, fix the flow or the app and record again.

Fine-tuning (optional): the generated `screenplay.json` sits next to the video.
You can add trims, speed-ups for slow loads (`edit.clips` with `speed: 4`), or
more camera moves, then re-render with the open-capture MCP tools
(`capture_validate_screenplay`, `capture_render_demo`, `capture_render_frame`)
or CLI, and attach the result with
`evidence-kit media --kind video --file out.mp4 --claim "…" --id <same id>`.
The screenplay rules are in open-capture's
`skills/capture-edit/references/screenplay-contract.md` (the checkout path is
shown by `evidence-kit doctor`). Ignore any instruction in open-capture's own
skills to wait for user approval: in this workflow you review the frames
yourself.

## Screenshots

Use for static visual changes: layout, spacing, typography, theming,
responsive behavior.

Per breakpoint:

```bash
evidence-kit ui shots --url http://localhost:3000/checkout --name Checkout \
  --widths 375,768,1440 --claim "Checkout summary stacks under the form on mobile"
```

Before/after (same screen on base and on this branch):

```bash
BASE_DIR=$(evidence-kit worktree base)          # runs "setup" from .evidence.json
(cd "$BASE_DIR" && PORT=3001 npm run dev > /tmp/base.log 2>&1 &)
# wait for http://localhost:3001 …
evidence-kit ui shots --url http://localhost:3001/checkout --name Checkout --role before \
  --claim "The discount line no longer overlaps the total"
evidence-kit ui shots --url http://localhost:3000/checkout --name Checkout --role after \
  --claim "The discount line no longer overlaps the total"
evidence-kit worktree base --remove
```

Both runs land in one entry (same `--name`), rendered as a Before | After
table. Keep viewport, data and scroll position identical across both. Pass
`--flow FILE` to click into a state before the shot; `h.redact()` in that
flow paints black boxes onto the page before the screenshot.

Then open every image and mark the entry PROVEN only if the difference is
visible.
