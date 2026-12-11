// Renders stills of a song to PNG in Node, for checking the look without a browser.
// npm run stills -- <song.wav> [--preset reels|youtube|canvas] [--times 12,45,60] [--range 40,70]
//   [--style prism|vinyl] [--frames 0,-1] (indices, negative from the end) [--title T] [--artist A] [--cover img] [--lrc file] [--params '{"glow":1}'] [--out dir] [--sheet]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, DOMMatrix, GlobalFonts, loadImage, type Image } from "@napi-rs/canvas";
import { analyze } from "../src/analysis/analyze";
import { parseLrc } from "../src/lyrics/lrc";
import { barStarts, frameCountFor, getPreset, snapCanvasRange } from "../src/presets";
import { buildFrame, type Scene } from "../src/render/frame";
import { defaultParams, getStyle } from "../src/styles";
import type { PresetId } from "../src/types";
import { readWav } from "./wav";

const here = fileURLToPath(new URL(".", import.meta.url));
const g = globalThis as Record<string, unknown>;
g.DOMMatrix ??= DOMMatrix;
g.OffscreenCanvas ??= class { constructor(w: number, h: number) { return createCanvas(w, h); } };

GlobalFonts.registerFromPath(join(here, "../../assets/fonts/LEMONMILK-Regular.otf"), "Lemon Milk");
GlobalFonts.registerFromPath(join(here, "../../assets/fonts/LEMONMILK-Bold.otf"), "Lemon Milk");
const kufi = join(here, "../node_modules/@fontsource/noto-kufi-arabic/files");
GlobalFonts.registerFromPath(join(kufi, "noto-kufi-arabic-arabic-400-normal.woff2"), "Noto Kufi Arabic");
GlobalFonts.registerFromPath(join(kufi, "noto-kufi-arabic-arabic-700-normal.woff2"), "Noto Kufi Arabic");

const args = process.argv.slice(2);
const song = args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.startsWith("--"));
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
if (!song) throw new Error("usage: npm run stills -- <song.wav> [options]");

const wav = readWav(song);
const mono = new Float32Array(wav.channels[0].length);
for (const ch of wav.channels) for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / wav.channels.length;

const preset = getPreset((opt("preset") ?? "reels") as PresetId);
let started = performance.now();
const track = analyze(mono, wav.sampleRate, { fps: preset.fps });
const analysisMs = performance.now() - started;
const style = getStyle(opt("style") ?? "prism");
const lyrics = opt("lrc") ? parseLrc(readFileSync(opt("lrc")!, "utf8")) : null;
let range = opt("range") ? (([a, b]) => ({ start: a, end: b }))(opt("range")!.split(",").map(Number)) : { start: 0, end: track.duration };
if (preset.loop && !opt("range")) range = snapCanvasRange(track.duration * 0.4, barStarts(track.beats, 4, track.beats[0] ?? 0)) ?? { start: 0, end: 6 };
const cover: Image | null = opt("cover") ? await loadImage(readFileSync(opt("cover")!)) : null;
const scene: Scene = {
  track, beats: track.beats, lyrics, preset, range,
  params: { ...defaultParams(style), ...(opt("params") ? JSON.parse(opt("params")!) : {}) },
  title: opt("title") ?? lyrics?.title ?? "", artist: opt("artist") ?? lyrics?.artist ?? "",
  cover: cover as unknown as CanvasImageSource,
  audio: { left: wav.channels[0], right: wav.channels[Math.min(1, wav.channels.length - 1)], sampleRate: wav.sampleRate },
};

const out = resolve(opt("out") ?? "out/stills");
mkdirSync(out, { recursive: true });
const canvas = createCanvas(preset.width, preset.height);
const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
const times = (opt("times") ?? "").split(",").filter(Boolean).map(Number);
const total = frameCountFor(preset, range);
const frameArg = (opt("frames") ?? "").split(",").filter(Boolean).map(Number).map((i) => (i < 0 ? total + i : i));
const indices = frameArg.length ? frameArg : times.length ? times.map((t) => Math.round((t - range.start) * preset.fps)) : [0, 15, 45, 90, 300].filter((i) => i < (range.end - range.start) * preset.fps);
const files: string[] = [];
started = performance.now();
for (const index of indices) {
  style.draw(ctx, buildFrame(scene, index));
  const file = join(out, `${basename(song).replace(/\.\w+$/, "")}-${preset.id}-${(range.start + index / preset.fps).toFixed(2)}s.png`);
  writeFileSync(file, canvas.toBuffer("image/png"));
  files.push(file);
}
const drawMs = (performance.now() - started) / indices.length;

if (args.includes("--sheet") && files.length > 1) {
  const cols = Math.min(files.length, preset.width > preset.height ? 2 : 4);
  const w = Math.round(preset.width / 3), h = Math.round(preset.height / 3);
  const rows = Math.ceil(files.length / cols);
  const sheet = createCanvas(cols * w, rows * h);
  const sctx = sheet.getContext("2d");
  for (let i = 0; i < files.length; i++) sctx.drawImage(await loadImage(readFileSync(files[i])), (i % cols) * w, Math.floor(i / cols) * h, w, h);
  const file = join(out, `sheet-${preset.id}.png`);
  writeFileSync(file, sheet.toBuffer("image/png"));
  files.push(file);
}
console.log(JSON.stringify({
  duration: +track.duration.toFixed(2), bpm: +track.bpm.toFixed(2), beats: track.beats.length, onsets: track.onsets.length,
  range, analysisMs: Math.round(analysisMs), drawMsPerFrame: +drawMs.toFixed(1), files,
}, null, 1));
