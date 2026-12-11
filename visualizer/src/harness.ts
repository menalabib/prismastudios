// Test page: exposes window.viz so Playwright (and visual checks) can drive the renderer.
import { analyze } from "./analysis/analyze";
import { decodeSong, type Song } from "./audio";
import { exportSupport, exportVideo } from "./export/encode";
import { ensureFonts } from "./fonts";
import { parseLrc } from "./lyrics/lrc";
import { barStarts, beatsAtTempo, getPreset, snapCanvasRange } from "./presets";
import { buildFrame, type Scene } from "./render/frame";
import { defaultParams, getStyle } from "./styles";
import type { FeatureTrack, PresetId, Range, StyleParams } from "./types";
import { clickTrack } from "../test/fixtures/synth";

interface SetupOptions {
  preset?: PresetId;
  fps?: number;
  range?: Range;
  params?: StyleParams;
  title?: string;
  artist?: string;
  coverUrl?: string;
  lrc?: string;
}

const view = document.querySelector<HTMLCanvasElement>("#view")!;
const status = document.querySelector<HTMLSpanElement>("#status")!;
const scrub = document.querySelector<HTMLInputElement>("#scrub")!;
const ctx = view.getContext("2d")!;
let song: Song | null = null;
let track: FeatureTrack | null = null;
let scene: Scene | null = null;

async function loadImage(url: string): Promise<ImageBitmap> {
  const blob = await (await fetch(url)).blob();
  return createImageBitmap(blob);
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function useSong(s: Song, fps: number) {
  song = s;
  const started = performance.now();
  track = analyze(s.mono, s.buffer.sampleRate, { fps });
  status.textContent = `analysed ${s.duration.toFixed(1)} s in ${(performance.now() - started).toFixed(0)} ms, ${track.bpm.toFixed(1)} BPM`;
}

const viz = {
  async loadUrl(url: string, fps = 30) {
    const data = await (await fetch(url)).arrayBuffer();
    await useSong(await decodeSong(data), fps);
    return viz.info();
  },
  /** Loads a song from a script that sets window.__SONG_B64 (works from file:// pages). */
  async loadScript(src: string, fps = 30) {
    await new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.onload = () => resolve();
      el.onerror = () => reject(new Error(`could not load ${src}`));
      document.head.append(el);
    });
    const b64 = (window as unknown as { __SONG_B64: string }).__SONG_B64;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await useSong(await decodeSong(bytes.buffer), fps);
    return viz.info();
  },
  async loadSynth(bpm = 120, seconds = 10, fps = 30) {
    const mono = clickTrack(bpm, seconds, 48000);
    const buffer = new AudioBuffer({ length: mono.length, numberOfChannels: 2, sampleRate: 48000 });
    buffer.copyToChannel(mono, 0);
    buffer.copyToChannel(mono, 1);
    await useSong({ buffer, mono, duration: buffer.duration }, fps);
    return viz.info();
  },
  async setup(o: SetupOptions = {}) {
    if (!song || !track) throw new Error("load a song first");
    await ensureFonts();
    const preset = getPreset(o.preset ?? "reels", o.fps ?? track.fps);
    const style = getStyle("prism");
    const beats = beatsAtTempo(track.beats, track.bpm, track.bpm, track.duration);
    let range = o.range ?? { start: 0, end: track.duration };
    if (preset.loop && !o.range) range = snapCanvasRange(0, barStarts(beats, 4, beats[0] ?? 0)) ?? { start: 0, end: 4 };
    const lyrics = o.lrc ? parseLrc(o.lrc) : null;
    scene = {
      track, beats, lyrics, preset, range,
      params: { ...defaultParams(style), ...o.params },
      title: o.title ?? lyrics?.title ?? "", artist: o.artist ?? lyrics?.artist ?? "",
      cover: o.coverUrl ? await loadImage(o.coverUrl) : null,
      audio: { left: song.buffer.getChannelData(0), right: song.buffer.getChannelData(Math.min(1, song.buffer.numberOfChannels - 1)), sampleRate: song.buffer.sampleRate },
    };
    view.width = preset.width;
    view.height = preset.height;
    scrub.max = String(Math.round((range.end - range.start) * preset.fps) - 1);
    return { range, frames: Number(scrub.max) + 1 };
  },
  /** Draws frame index into the visible canvas and returns a hash of its pixels. */
  render(index: number): number {
    if (!scene) throw new Error("call setup first");
    getStyle("prism").draw(ctx, buildFrame(scene, index));
    scrub.value = String(index);
    const data = ctx.getImageData(0, 0, view.width, view.height).data;
    let h = 2166136261;
    for (let i = 0; i < data.length; i += 4) h = Math.imul(h ^ data[i] ^ (data[i + 1] << 8) ^ (data[i + 2] << 16), 16777619);
    return h >>> 0;
  },
  /** Mean absolute difference per channel (0..255) between two rendered frames. */
  diff(a: number, b: number): number {
    viz.render(a);
    const pa = ctx.getImageData(0, 0, view.width, view.height).data.slice();
    viz.render(b);
    const pb = ctx.getImageData(0, 0, view.width, view.height).data;
    let sum = 0;
    for (let i = 0; i < pa.length; i += 4) sum += Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]);
    return sum / ((pa.length / 4) * 3);
  },
  /** Mean luminance of a region of the visible canvas, 0..255. */
  brightness(x: number, y: number, w: number, h: number): number {
    const data = ctx.getImageData(x, y, w, h).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    return sum / (data.length / 4);
  },
  info() {
    if (!track) return null;
    return { duration: track.duration, bpm: track.bpm, beats: track.beats.length, frames: track.frameCount, firstBeats: track.beats.slice(0, 8) };
  },
  frameAt(seconds: number): number {
    return Math.round((seconds - (scene?.range.start ?? 0)) * (scene?.preset.fps ?? 30));
  },
  support: () => exportSupport(scene!.preset),
  /** Exports the current scene; returns the MP4 as base64. */
  async export(): Promise<string> {
    if (!scene || !song) throw new Error("call setup first");
    const problem = await exportSupport(scene.preset);
    if (problem) throw new Error(problem);
    const started = performance.now();
    const blob = await exportVideo({
      scene, style: getStyle("prism"), audio: song.buffer,
      onProgress: (d, t) => { status.textContent = `export ${d}/${t}`; },
    });
    status.textContent = `exported ${(blob.size / 1e6).toFixed(1)} MB in ${((performance.now() - started) / 1000).toFixed(1)} s`;
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
  },
};

scrub.addEventListener("input", () => scene && viz.render(Number(scrub.value)));
(window as unknown as { viz: typeof viz }).viz = viz;

// ?song=<url>&preset=<id>&t=<seconds> renders a still for quick visual checks.
const q = new URLSearchParams(location.search);
if (q.get("song") || q.get("songjs")) {
  (async () => {
    if (q.get("songjs")) await viz.loadScript(q.get("songjs")!);
    else await viz.loadUrl(q.get("song")!);
    await viz.setup({
      preset: (q.get("preset") as PresetId) ?? "reels",
      title: q.get("title") ?? "", artist: q.get("artist") ?? "",
      coverUrl: q.get("cover") ?? undefined,
    });
    viz.render(viz.frameAt(Number(q.get("t") ?? 30)));
  })().catch((e) => { status.textContent = String(e); });
}
