import fs from "node:fs";
import path from "node:path";
import { run, which } from "./exec.mjs";

export const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".m4v", ".mkv"]);
export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

export function isVideo(file) {
  return VIDEO_EXT.has(path.extname(file).toLowerCase());
}

export function probe(file) {
  const res = run("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    file,
  ]);
  if (res.code !== 0) throw new Error(`ffprobe could not read ${file}: ${res.stderr.trim()}`);
  const info = JSON.parse(res.stdout);
  const video = info.streams.find((s) => s.codec_type === "video");
  const audio = info.streams.find((s) => s.codec_type === "audio");
  return {
    width: video?.width ?? null,
    height: video?.height ?? null,
    codec: video?.codec_name ?? null,
    pix_fmt: video?.pix_fmt ?? null,
    fps: video?.avg_frame_rate ? evalRate(video.avg_frame_rate) : null,
    duration_ms: Math.round(Number.parseFloat(info.format?.duration ?? "0") * 1000),
    has_audio: Boolean(audio),
    bytes: fs.statSync(file).size,
  };
}

function evalRate(r) {
  const [a, b] = r.split("/").map(Number);
  return b ? a / b : a;
}

/**
 * @param {string} src
 * @param {string} dest
 * @param {{ width: number, fps: number, crf?: number, bitrateK?: number, hasAudio: boolean }} opts
 */
function encode(src, dest, { width, fps, crf, bitrateK, hasAudio }) {
  const vf = [`scale='min(${width},iw)':-2:flags=lanczos`, `fps='min(${fps},source_fps)'`].join(",");
  const args = ["-y", "-v", "error", "-i", src, "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"];
  if (bitrateK) args.push("-b:v", `${bitrateK}k`, "-maxrate", `${Math.round(bitrateK * 1.2)}k`, "-bufsize", `${bitrateK * 2}k`);
  else args.push("-crf", String(crf));
  if (hasAudio) args.push("-c:a", "aac", "-b:a", "96k");
  else args.push("-an");
  args.push("-movflags", "+faststart", dest);
  let res = run("ffmpeg", args);
  if (res.code !== 0 && /source_fps/.test(res.stderr)) {
    // Older ffmpeg builds lack the source_fps constant in the fps filter.
    const i = args.indexOf(vf);
    args[i] = `scale='min(${width},iw)':-2:flags=lanczos,fps=${fps}`;
    res = run("ffmpeg", args);
  }
  if (res.code !== 0) throw new Error(`ffmpeg failed: ${res.stderr.trim()}`);
}

/**
 * Make a video GitHub will play inline everywhere: H.264 MP4 under maxMB.
 * Returns { path, bytes, reencoded, attempts }.
 * @param {string} src
 * @param {string} destDir
 * @param {{ maxMB?: number, width?: number, fps?: number, name?: string }} [opts]
 */
export function fitVideo(src, destDir, { maxMB = 10, width = 1280, fps = 30, name } = {}) {
  if (!which("ffmpeg") || !which("ffprobe")) throw new Error("ffmpeg and ffprobe are required for video evidence.");
  const limit = maxMB * 1024 * 1024;
  const info = probe(src);
  fs.mkdirSync(destDir, { recursive: true });
  const base = name ?? path.basename(src).replace(/\.[^.]+$/, "");
  const dest = path.join(destDir, `${base}.mp4`);
  const alreadyFine =
    path.extname(src).toLowerCase() === ".mp4" && info.codec === "h264" && info.pix_fmt === "yuv420p" && info.bytes <= limit;
  if (alreadyFine) {
    if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
    return { path: dest, bytes: info.bytes, reencoded: false, attempts: 0, duration_ms: info.duration_ms };
  }
  const tmp = path.join(destDir, `.${base}.tmp.mp4`);
  let attempts = 0;
  encode(src, tmp, { width, fps, crf: 26, hasAudio: info.has_audio });
  attempts++;
  let bytes = fs.statSync(tmp).size;
  const seconds = Math.max(1, info.duration_ms / 1000);
  let targetK = Math.floor(((limit * 0.9 * 8) / seconds / 1000) - (info.has_audio ? 96 : 0));
  let curWidth = width;
  while (bytes > limit && attempts < 5) {
    if (targetK < 250 && curWidth > 854) curWidth = Math.max(854, Math.round(curWidth * 0.75));
    encode(src, tmp, { width: curWidth, fps: Math.min(fps, 24), bitrateK: Math.max(120, targetK), hasAudio: info.has_audio });
    attempts++;
    bytes = fs.statSync(tmp).size;
    targetK = Math.floor(targetK * 0.8);
  }
  if (bytes > limit) {
    fs.rmSync(tmp, { force: true });
    throw new Error(
      `Could not fit ${path.basename(src)} under ${maxMB} MB (last try ${(bytes / 1048576).toFixed(1)} MB). Trim the clip or speed up idle spans.`,
    );
  }
  fs.renameSync(tmp, dest);
  return { path: dest, bytes, reencoded: true, attempts, duration_ms: info.duration_ms };
}
