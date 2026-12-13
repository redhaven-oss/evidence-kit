// Example flow for `evidence-kit ui record`.
// The recorder opens --url first, starts recording, then calls this function.
// Use real Playwright input (click, fill, press) — synthetic DOM events are not
// recorded. Keep it short: 6–20 seconds of story is ideal.
//
// Helpers (h):
//   h.caption(text)          caption from now until the next caption (≤ 65 chars, plain ASCII)
//   await h.hold(ms)         pause so a reviewer can see the state
//   await h.highlight(sel)   draw a box around an element for ~1.8 s
//   await h.zoom(sel, 1.6)   zoom the camera onto an element; h.zoomOut() to return
//   await h.redact(sel)      black out an element from now to the end (emails, tokens, names)
//   h.baseUrl                origin of --url, for page.goto(`${h.baseUrl}/path`)

export default async function flow(page, h) {
  h.caption("Open the filters panel.");
  await page.getByRole("button", { name: "Filters" }).click();
  await h.hold(800);

  h.caption("Pick the Archived status.");
  await page.getByLabel("Status").selectOption("archived");
  await h.highlight('[data-testid="results-count"]');
  await h.hold(1200);

  h.caption("Only archived projects remain in the list.");
  await h.zoom('[data-testid="results"]', 1.4);
  await h.hold(1500);
  h.zoomOut();
}
