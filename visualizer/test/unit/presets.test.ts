import { describe, expect, it } from "vitest";
import {
  CANVAS_MAX, CANVAS_MIN, REELS_CAP, barStarts, beatsAtTempo, frameCountFor, getPreset, snapCanvasRange, validateRange,
} from "../../src/presets";
import { buildFrame, featuresAt, type Scene } from "../../src/render/frame";
import { BAND_COUNT, type FeatureTrack, type PresetId } from "../../src/types";

function grid(bpm: number, seconds: number, first = 0.5): number[] {
  const out: number[] = [];
  for (let t = first; t < seconds; t += 60 / bpm) out.push(t);
  return out;
}

/** A track whose features change smoothly and differently at every frame. */
function fakeTrack(seconds: number, fps = 30, bins = 64): FeatureTrack {
  const frameCount = Math.ceil(seconds * fps);
  const wave = (k: number) => Float32Array.from({ length: frameCount }, (_, i) => 0.5 + 0.5 * Math.sin(i * 0.07 * (k + 1)));
  const spectrum = new Float32Array(frameCount * bins);
  for (let i = 0; i < frameCount; i++) for (let b = 0; b < bins; b++) spectrum[i * bins + b] = 0.5 + 0.5 * Math.sin(i * 0.05 + b * 0.3);
  const bands = Array.from({ length: BAND_COUNT }, (_, k) => wave(k));
  return {
    fps, frameCount, duration: seconds, sampleRate: 48000,
    rms: wave(0), bandEnergy: bands, level: wave(1), flow: wave(2), bands, bins, spectrum,
    onsets: [], beats: grid(120, seconds), bpm: 120, peaks: new Float32Array(100),
    chroma: new Float32Array(frameCount * 12), chords: [{ time: 0, root: 0, minor: false, level: 0.5 }], kicks: [],
    stems: { rate: 86, voice: new Float32Array(8), music: new Float32Array(8), drums: new Float32Array(8) },
  };
}

function scene(preset: PresetId, track: FeatureTrack, start: number, end: number): Scene {
  return {
    track, beats: track.beats, lyrics: null, preset: getPreset(preset), range: { start, end },
    params: {}, title: "", artist: "", cover: null,
  };
}

describe("presets", () => {
  it("has the platform sizes and frame rates", () => {
    expect(getPreset("reels")).toMatchObject({ width: 1080, height: 1920, fps: 30, audio: true });
    expect(getPreset("youtube")).toMatchObject({ width: 1920, height: 1080, fps: 30, audio: true });
    expect(getPreset("youtube", 60).fps).toBe(60);
    expect(getPreset("canvas")).toMatchObject({ width: 1080, height: 1920, fps: 30, audio: false, text: false, intro: false, loop: true });
  });

  it("keeps the safe area inside the frame and clear of the Reels UI", () => {
    for (const id of ["reels", "youtube", "canvas"] as PresetId[]) {
      const p = getPreset(id);
      const s = p.safeArea;
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + s.w).toBeLessThanOrEqual(p.width);
      expect(s.y + s.h).toBeLessThanOrEqual(p.height);
    }
    const r = getPreset("reels").safeArea;
    expect(r.y + r.h).toBeLessThanOrEqual(1920 * 0.75);
    expect(r.x + r.w).toBeLessThanOrEqual(1080 * 0.85);
  });

  it("enforces the Reels cap and the Canvas 3–8 s window", () => {
    const reels = getPreset("reels"), canvas = getPreset("canvas");
    expect(validateRange(reels, { start: 10, end: 10 + REELS_CAP }, 300)).toBeNull();
    expect(validateRange(reels, { start: 10, end: 11 + REELS_CAP }, 300)).toMatch(/at most/);
    expect(validateRange(canvas, { start: 0, end: 6 }, 300)).toBeNull();
    expect(validateRange(canvas, { start: 0, end: CANVAS_MIN - 0.1 }, 300)).toMatch(/at least/);
    expect(validateRange(canvas, { start: 0, end: CANVAS_MAX + 0.1 }, 300)).toMatch(/at most/);
    expect(validateRange(reels, { start: 290, end: 310 }, 300)).toMatch(/past the song/);
  });

  it("gives loops a whole number of frames", () => {
    expect(frameCountFor(getPreset("canvas"), { start: 1, end: 1 + 7.58 })).toBe(227);
    expect(frameCountFor(getPreset("reels"), { start: 0, end: 3.33 })).toBe(100);
  });
});

describe("tempo and bars", () => {
  it("doubles and halves the detected beats", () => {
    const beats = grid(80, 10);
    const doubled = beatsAtTempo(beats, 80, 160, 10);
    expect(doubled.length).toBe(beats.length * 2 - 1);
    expect(doubled[1]).toBeCloseTo((beats[0] + beats[1]) / 2, 6);
    expect(beatsAtTempo(beats, 80, 40, 10)).toEqual(beats.filter((_, i) => i % 2 === 0));
  });

  it("counts bars from the beat marked as beat 1", () => {
    const beats = grid(120, 20);              // 0.5, 1.0, 1.5, ...
    const bars = barStarts(beats, 4, 1.02);   // beat 1 is the one at 1.0 s
    expect(bars[0]).toBeCloseTo(1.0, 6);
    for (let i = 1; i < bars.length; i++) expect(bars[i] - bars[i - 1]).toBeCloseTo(2, 6);
  });

  it("snaps a Canvas loop to whole bars within 3–8 s", () => {
    const bars120 = barStarts(grid(120, 60), 4, 0.5); // 2 s bars
    const r = snapCanvasRange(10.3, bars120)!;
    expect(r.start).toBeCloseTo(10.5, 6);
    expect(r.end - r.start).toBeCloseTo(8, 6);

    const bars95 = barStarts(grid(95, 60), 4, 0.5);   // 2.526 s bars
    const r95 = snapCanvasRange(20, bars95)!;
    expect((r95.end - r95.start) / (240 / 95)).toBeCloseTo(3, 6);

    const late = snapCanvasRange(59, bars120)!;       // no room after the nearest bar
    expect(late.end).toBeLessThanOrEqual(60);
    expect(late.end - late.start).toBeGreaterThanOrEqual(CANVAS_MIN);
  });
});

describe("canvas loop", () => {
  it("makes the last frame's features flow into the first", () => {
    const track = fakeTrack(30);
    const s = scene("canvas", track, 10.5, 18.5);
    const n = frameCountFor(s.preset, s.range);
    // The frame after the last one is frame 0, so the last should match the audio one frame before the loop start.
    const first = featuresAt(track, track.beats, s.range.start - 1 / s.preset.fps);
    const last = buildFrame(s, n - 1).features;
    const unblended = buildFrame({ ...s, preset: { ...s.preset, loop: false } }, n - 1).features;
    const diff = (a: Float32Array, b: Float32Array) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
    expect(diff(last.spectrum, first.spectrum)).toBeLessThan(0.03);
    expect(Math.abs(last.level - first.level)).toBeLessThan(0.03);
    expect(diff(unblended.spectrum, first.spectrum)).toBeGreaterThan(0.1); // the blend is doing the work
  });

  it("leaves frames before the fade untouched", () => {
    const track = fakeTrack(30);
    const s = scene("canvas", track, 10.5, 18.5);
    const a = buildFrame(s, 30).features;
    const b = buildFrame({ ...s, preset: { ...s.preset, loop: false } }, 30).features;
    expect(a.spectrum).toEqual(b.spectrum);
  });
});
