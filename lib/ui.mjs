import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { run } from "./exec.mjs";
import { branchDir } from "./manifest.mjs";
import { fitVideo, probe } from "./media.mjs";
import { ensureOpenCapture, openCapture } from "./opencapture.mjs";

/** @import { Log } from "./types.d.ts" */

export function toolsDir(root) {
  return path.join(root, ".evidence", "tools");
}

const PLAYWRIGHT_PACKAGES = ["playwright", "@playwright/test", "playwright-core"];

/** The directory of an installed package, found by walking up from its resolved entry point. */
function packageDir(resolved, name) {
  let dir = path.dirname(resolved);
  while (dir !== path.dirname(dir)) {
    const pj = path.join(dir, "package.json");
    if (fs.existsSync(pj)) {
      try {
        if (JSON.parse(fs.readFileSync(pj, "utf8")).name === name) return dir;
      } catch {
        // not a readable package.json; keep walking
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

function inside(file, dir) {
  const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * The first Playwright package resolvable from `base`, without loading it. With `local`, only a
 * package installed under `base` counts, not one Node finds in a parent or global folder.
 */
function resolvePlaywright(base, { local = true } = {}) {
  if (!fs.existsSync(base)) return null;
  const req = createRequire(path.join(base, "package.json"));
  for (const pkg of PLAYWRIGHT_PACKAGES) {
    try {
      const resolved = req.resolve(pkg);
      if (local && !inside(resolved, base)) continue;
      return { pkg, resolved, dir: packageDir(resolved, pkg) };
    } catch {
      // try the next package name
    }
  }
  return null;
}

/** Whether this Playwright's own Chromium build is installed. */
function hasBrowser(chromium) {
  try {
    const exe = chromium.executablePath();
    return Boolean(exe) && fs.existsSync(exe);
  } catch {
    return false;
  }
}

/**
 * Find Playwright: the repo's own copy first, then evidence-kit's tools dir, then any copy Node
 * resolves from outside the repo.
 * A copy whose Chromium is installed wins over one whose Chromium is missing,
 * so a repo that has Playwright but never installed its browser still records
 * with the tools copy. `browser` says whether the chosen copy has its Chromium.
 */
export async function loadPlaywright(root) {
  const found = [];
  /** @type {[ReturnType<typeof resolvePlaywright>, string][]} */
  const candidates = [
    [resolvePlaywright(root), "repo"],
    [resolvePlaywright(toolsDir(root)), "evidence-kit tools"],
    // Last: a copy Node finds outside the repo, e.g. a global install.
    [resolvePlaywright(root, { local: false }), "outside the repo"],
  ];
  for (const [hit, where] of candidates) {
    if (!hit || found.some((f) => f.resolved === hit.resolved)) continue;
    try {
      const mod = await import(pathToFileURL(hit.resolved).href);
      const chromium = mod.chromium ?? mod.default?.chromium;
      if (!chromium) continue;
      found.push({ chromium, from: `${hit.pkg} (${where})`, browser: hasBrowser(chromium), resolved: hit.resolved });
    } catch {
      // not loadable; try the next base
    }
  }
  if (!found.length) {
    throw new Error("Playwright is not installed. Run `evidence-kit ui install` (or add playwright to the repo's devDependencies).");
  }
  const { resolved: _resolved, ...pick } = found.find((f) => f.browser) ?? found[0];
  return pick;
}

/**
 * Install Chromium for the Playwright that recordings will use. When the repo
 * has its own Playwright, this runs that copy's CLI, so the browser build
 * matches it. Otherwise it installs Playwright + Chromium into .evidence/tools
 * (gitignored). Run it after the repo's dependencies are installed.
 */
export function installPlaywright(root, { withDeps = false, version = /** @type {string | null} */ (null), log = /** @type {Log} */ (() => {}) } = {}) {
  const browserArgs = ["install", ...(withDeps ? ["--with-deps"] : []), "chromium"];
  const repo = resolvePlaywright(root);
  const cli = repo?.dir && playwrightCli(repo.dir);
  if (repo?.dir && cli) {
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(repo.dir, "package.json"), "utf8")).version;
    if (version) log(`ignoring --version ${version}: the repo has ${repo.pkg} ${pkgVersion}, and recordings use it`);
    log(`installing Chromium for the repo's ${repo.pkg} ${pkgVersion}: playwright ${browserArgs.join(" ")}`);
    const res = run(process.execPath, [cli, ...browserArgs], { cwd: root });
    if (res.code !== 0) throw new Error(`playwright install failed: ${(res.stderr || res.stdout).trim()}`);
    return { mode: "repo", pkg: repo.pkg, version: pkgVersion, dir: repo.dir };
  }

  const dir = toolsDir(root);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, "package.json"))) {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "evidence-kit-tools", private: true }, null, 2));
  }
  log(`installing playwright@${version ?? "latest"} into ${dir}`);
  let res = run("npm", ["install", "--no-audit", "--no-fund", "--prefix", dir, `playwright@${version ?? "latest"}`]);
  if (res.code !== 0) throw new Error(`npm install playwright failed: ${res.stderr.trim()}`);
  log(`npx playwright ${browserArgs.join(" ")}`);
  res = run("npx", ["--prefix", dir, "playwright", ...browserArgs], { cwd: dir });
  if (res.code !== 0) throw new Error(`playwright install failed: ${(res.stderr || res.stdout).trim()}`);
  return { mode: "tools", pkg: "playwright", version: version ?? "latest", dir };
}

/** The `playwright` CLI script a Playwright package ships (its package.json "bin"). */
function playwrightCli(dir) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const bin = typeof pj.bin === "string" ? pj.bin : pj.bin?.playwright;
    if (bin && fs.existsSync(path.join(dir, bin))) return path.join(dir, bin);
  } catch {
    // fall through
  }
  return null;
}

/**
 * Launch headless Chromium. Uses EVIDENCE_KIT_BROWSER (a path to a Chrome or
 * Chromium binary) when set; otherwise Playwright's bundled Chromium, falling
 * back to an installed Google Chrome if the bundled one is missing.
 */
export async function launchBrowser(chromium) {
  const custom = process.env.EVIDENCE_KIT_BROWSER;
  if (custom) return chromium.launch({ headless: true, executablePath: custom });
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    if (!/Executable doesn't exist|browserType\.launch/.test(err.message)) throw err;
    try {
      return await chromium.launch({ headless: true, channel: "chrome" });
    } catch {
      throw new Error("No Chromium found. Run `evidence-kit ui install`, or set EVIDENCE_KIT_BROWSER to a Chrome/Chromium binary.");
    }
  }
}

export function parseViewport(s = "1440x900") {
  const m = String(s).match(/^(\d+)x(\d+)$/);
  if (!m) throw new Error(`Bad viewport "${s}", expected WIDTHxHEIGHT.`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

async function boxOf(page, target) {
  const locator = typeof target === "string" ? page.locator(target).first() : target;
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Element is not visible: ${typeof target === "string" ? target : "locator"}`);
  return box;
}

/**
 * Build the helper object passed to a flow. Every helper records a wall-clock
 * timestamp so it can be mapped onto the recording's frame-0 clock later.
 */
function makeHelpers(page, marks, opts) {
  const now = () => Date.now() / 1000;
  return {
    url: opts.url,
    baseUrl: opts.url ? new URL(opts.url).origin : null,
    /** Show a caption from now until the next caption (or ~2.5 s). */
    caption(text) {
      marks.captions.push({ epoch: now(), text: String(text) });
    },
    /** Pause so a reviewer can see the current state. */
    async hold(ms = 1200) {
      await page.waitForTimeout(ms);
    },
    /** Draw a highlight box around an element for `ms`. */
    async highlight(target, ms = 1800) {
      const box = await boxOf(page, target);
      marks.highlights.push({ epoch: now(), ms, box });
    },
    /** Black out an element from now until the end of the video. */
    async redact(target, pad = 6) {
      const box = await boxOf(page, target);
      marks.redactions.push({ epoch: now(), box, pad });
    },
    /** Zoom the camera onto an element. */
    async zoom(target, factor = 1.6) {
      const box = await boxOf(page, target);
      marks.camera.push({ epoch: now(), center: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, zoom: factor });
    },
    /** Zoom back out to the full frame. */
    zoomOut() {
      marks.camera.push({ epoch: now(), center: null, zoom: 1 });
    },
  };
}

const toMs = (epoch, t0, duration) => Math.max(0, Math.min(duration, Math.round((epoch - t0) * 1000)));

function clampRect(r, w, h) {
  const x = Math.max(0, Math.min(w - 1, r.x));
  const y = Math.max(0, Math.min(h - 1, r.y));
  return { x, y, width: Math.max(1, Math.min(w - x, r.width)), height: Math.max(1, Math.min(h - y, r.height)) };
}

/** Turn recorded marks into a Screenplay v1 document. */
export function buildScreenplay({ recording, durationMs, video, viewport, marks, t0, renderWidth, fps, accent }) {
  const sx = video.width / viewport.width;
  const sy = video.height / viewport.height;
  const scaleBox = (b, pad = 0) =>
    clampRect({ x: (b.x - pad) * sx, y: (b.y - pad) * sy, width: (b.width + 2 * pad) * sx, height: (b.height + 2 * pad) * sy }, video.width, video.height);
  const last = Math.max(1, durationMs - 1);

  const captions = [];
  marks.captions.forEach((c, i) => {
    const start = toMs(c.epoch, t0, last);
    const next = marks.captions[i + 1];
    const end = Math.min(last, next ? toMs(next.epoch, t0, last) : start + 2600);
    if (end > start) captions.push({ start_ms: start, end_ms: end, text: c.text.slice(0, 65) });
  });
  for (let i = 1; i < captions.length; i++) {
    if (captions[i].start_ms < captions[i - 1].end_ms) captions[i - 1].end_ms = captions[i].start_ms;
  }

  const highlights = marks.highlights
    .map((h) => {
      const start = toMs(h.epoch, t0, last);
      return { start_ms: start, end_ms: Math.min(last, start + h.ms), rect: scaleBox(h.box, 6) };
    })
    .filter((h) => h.end_ms > h.start_ms);

  // Redactions run from the first frame they apply to until the end. Starting
  // a little early covers the frame the element first appeared in.
  const redactions = marks.redactions.map((r) => ({
    start_ms: Math.max(0, toMs(r.epoch, t0, last) - 200),
    end_ms: durationMs,
    rect: scaleBox(r.box, r.pad + 4),
  }));

  let camera;
  if (marks.camera.length) {
    camera = [{ at_ms: 0, center: { x: video.width / 2, y: video.height / 2 }, zoom: 1 }];
    for (const k of marks.camera) {
      let at = toMs(k.epoch, t0, last);
      if (at <= camera[camera.length - 1].at_ms) at = camera[camera.length - 1].at_ms + 1;
      if (at > last) break;
      const center = k.center ? { x: k.center.x * sx, y: k.center.y * sy } : { x: video.width / 2, y: video.height / 2 };
      camera.push({ at_ms: at, center, zoom: k.zoom });
    }
  }

  const edit = {
    clips: [{ start_ms: 0, end_ms: durationMs, speed: 1 }],
    cover: { at_ms: Math.max(0, durationMs - 150) },
    style: { accent },
  };
  if (captions.length) edit.captions = captions;
  if (highlights.length) edit.highlights = highlights;
  if (redactions.length) edit.redactions = redactions;
  if (camera && camera.length > 1) edit.camera = camera;

  return {
    version: 1,
    recording,
    edit,
    render: { width: Math.min(renderWidth, video.width - (video.width % 2)), fps },
  };
}

/**
 * Record a headless browser flow with open-capture and render a review-ready
 * MP4. Returns { video, screenplay, previews, durationMs }.
 */
export async function recordFlow({
  root,
  flowPath,
  url,
  name = "demo",
  viewport = { width: 1440, height: 900 },
  storageState = /** @type {string | null} */ (null),
  colorScheme = "light",
  accent = "#4a8fff",
  renderWidth = 1280,
  fps = 30,
  maxMB = 10,
  keepRaw = false,
  log = /** @type {Log} */ (() => {}),
}) {
  const ocDir = ensureOpenCapture({ log });
  const { startCapture } = await import(pathToFileURL(path.join(ocDir, "src", "helpers", "cdp-recorder.mjs")).href);
  const { chromium, from } = await loadPlaywright(root);
  log(`playwright from ${from}`);
  const flowMod = await import(pathToFileURL(path.resolve(flowPath)).href);
  const flow = flowMod.default ?? flowMod.flow;
  if (typeof flow !== "function") throw new Error(`${flowPath} must export a default async function (page, h).`);

  const outDir = path.join(branchDir(root), "ui", name);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const rawFrames = path.join(outDir, "raw-frames");
  fs.mkdirSync(rawFrames);

  const browser = await launchBrowser(chromium);
  const marks = newMarks();
  let stopped;
  try {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      colorScheme,
      reducedMotion: "no-preference",
      ...(storageState ? { storageState } : {}),
    });
    const page = await context.newPage();
    if (url) await page.goto(url, { waitUntil: "load" });
    await page.waitForTimeout(300);
    const session = await startCapture(page, rawFrames, { hideCursor: true });
    await page.waitForTimeout(700);
    const h = makeHelpers(page, marks, { url });
    try {
      await flow(page, h);
    } catch (err) {
      await session.stop(name, "failed").catch(() => {});
      throw new Error(`The flow threw before finishing: ${err.message}`);
    }
    await page.waitForTimeout(1500); // hold the result
    stopped = await session.stop(name, "passed");
  } finally {
    await browser.close().catch(() => {});
  }

  const rawVideo = path.join(outDir, "raw.webm");
  openCapture(["encode-capture", stopped.manifestPath, "--fps", String(fps), "-o", rawVideo]);
  const sidecar = JSON.parse(fs.readFileSync(path.join(outDir, "raw.json"), "utf8"));
  const info = probe(rawVideo);
  const t0 = stopped.manifest.firstFrameEpochSeconds;
  const recording = { ...sidecar.recording, path: "raw.webm" };
  const screenplay = buildScreenplay({
    recording,
    durationMs: info.duration_ms,
    video: { width: info.width, height: info.height },
    viewport,
    marks,
    t0,
    renderWidth,
    fps,
    accent,
  });
  const screenplayPath = path.join(outDir, "screenplay.json");
  fs.writeFileSync(screenplayPath, JSON.stringify(screenplay, null, 2) + "\n");
  openCapture(["validate", screenplayPath]);
  const rendered = path.join(outDir, `${name}.rendered.mp4`);
  openCapture(["render", screenplayPath, "-o", rendered]);
  const fitted = fitVideo(rendered, outDir, { maxMB, width: renderWidth, fps, name });
  fs.rmSync(rendered, { force: true });

  const previews = renderPreviews(screenplayPath, screenplay, outDir);
  if (!keepRaw) fs.rmSync(rawFrames, { recursive: true, force: true });
  return {
    video: fitted.path,
    bytes: fitted.bytes,
    durationMs: info.duration_ms,
    screenplay: screenplayPath,
    previews,
    captions: screenplay.edit.captions?.length ?? 0,
    redactions: screenplay.edit.redactions?.length ?? 0,
  };
}

/** Render a few still frames for the agent to look at before claiming PROVEN. */
export function renderPreviews(screenplayPath, screenplay, outDir) {
  const times = new Set([screenplay.edit.cover.at_ms]);
  for (const c of (screenplay.edit.captions ?? []).slice(0, 3)) times.add(Math.round((c.start_ms + c.end_ms) / 2));
  for (const r of (screenplay.edit.redactions ?? []).slice(0, 2)) times.add(Math.min(r.start_ms + 400, r.end_ms - 1));
  const previews = [];
  for (const at of [...times].sort((a, b) => a - b)) {
    const out = path.join(outDir, `preview-${String(at).padStart(6, "0")}.png`);
    openCapture(["frame", screenplayPath, "--at-ms", String(at), "-o", out]);
    previews.push(out);
  }
  return previews;
}

/** @returns {{ captions: any[], highlights: any[], redactions: any[], camera: any[] }} */
const newMarks = () => ({ captions: [], highlights: [], redactions: [], camera: [] });

/** Take viewport screenshots of a page at one or more widths. */
export async function screenshots({ root, url, widths = [1440], height = 900, flowPath = /** @type {string | null} */ (null), name = "screen", role = /** @type {string | null} */ (null), fullPage = false, storageState = /** @type {string | null} */ (null) }) {
  const { chromium } = await loadPlaywright(root);
  const flow = flowPath ? (await import(pathToFileURL(path.resolve(flowPath)).href)).default : null;
  const outDir = path.join(branchDir(root), "shots");
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await launchBrowser(chromium);
  const files = [];
  try {
    for (const width of widths) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, ...(storageState ? { storageState } : {}) });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "networkidle" }).catch(() => page.goto(url, { waitUntil: "load" }));
      if (flow) {
        const marks = newMarks();
        await flow(page, makeHelpers(page, marks, { url }));
        // Screenshots have no render pass, so paint redactions onto the page.
        if (marks.redactions.length) {
          await page.evaluate((boxes) => {
            for (const b of boxes) {
              const d = document.createElement("div");
              d.setAttribute("data-evidence-redaction", "");
              Object.assign(d.style, {
                position: "fixed",
                left: `${b.x - b.pad}px`,
                top: `${b.y - b.pad}px`,
                width: `${b.width + 2 * b.pad}px`,
                height: `${b.height + 2 * b.pad}px`,
                background: "#111318",
                zIndex: "2147483647",
              });
              document.body.appendChild(d);
            }
          }, marks.redactions.map((r) => ({ ...r.box, pad: r.pad })));
        }
      }
      const file = path.join(outDir, `${name.replace(/[^A-Za-z0-9._-]/g, "_")}${role ? `-${role}` : ""}-${width}.png`);
      await page.screenshot({ path: file, fullPage });
      files.push({ path: file, width, screen: name, role });
      await context.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return files;
}
