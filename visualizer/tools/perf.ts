// Times each style's draw at a given size, without encoding: npm run perf -- <song.wav> [--cover img] [--scale 0.5] [--style id]
import { readFileSync } from "node:fs";
import { createCanvas, DOMMatrix, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/analysis/analyze";
import { getPreset } from "../src/presets";
import { buildFrame, type Scene } from "../src/render/frame";
import { STYLES, defaultParams } from "../src/styles";
import { readWav } from "./wav";

const here = fileURLToPath(new URL(".", import.meta.url));
const g = globalThis as Record<string, unknown>;
g.DOMMatrix ??= DOMMatrix;
g.OffscreenCanvas ??= class { constructor(w: number, h: number) { return createCanvas(w, h); } };
GlobalFonts.registerFromPath(join(here, "../../assets/fonts/LEMONMILK-Bold.otf"), "Lemon Milk");
const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const wav = readWav(args[0]);
const mono = wav.channels[0];
const track = analyze(mono, wav.sampleRate, { fps: 30 });
const cover = opt("cover") ? await loadImage(readFileSync(opt("cover")!)) : null;
const scale = Number(opt("scale") ?? 1);
const preset = getPreset("reels");
const canvas = createCanvas(Math.round(preset.width * scale), Math.round(preset.height * scale));
const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
for (const style of STYLES.filter((s) => !opt("style") || s.id === opt("style"))) {
  const scene: Scene = {
    track, beats: track.beats, lyrics: { lines: [{ time: 55, text: "That small toothy grin" }] }, preset, range: { start: 50, end: 80 },
    params: defaultParams(style), title: "Coming Home", artist: "Mena Labib", cover: cover as unknown as CanvasImageSource,
    audio: { left: wav.channels[0], right: wav.channels[1] ?? wav.channels[0], sampleRate: wav.sampleRate },
  };
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  // Reading a pixel makes the canvas finish its queued drawing, so each frame's cost lands on its own style.
  const finish = () => ctx.getImageData(0, 0, 1, 1);
  for (let i = 0; i < 3; i++) { style.draw(ctx, buildFrame(scene, 150 + i)); finish(); } // warm caches
  const t0 = performance.now();
  const n = 20;
  for (let i = 0; i < n; i++) { style.draw(ctx, buildFrame(scene, 160 + i)); finish(); }
  console.log(style.name.padEnd(16), ((performance.now() - t0) / n).toFixed(1).padStart(6), "ms per frame");
}
