import type { Preset, PresetId, Range, Rect } from "./types";

function rect(width: number, height: number, left: number, top: number, right: number, bottom: number): Rect {
  return {
    x: Math.round(width * left),
    y: Math.round(height * top),
    w: Math.round(width * (1 - left - right)),
    h: Math.round(height * (1 - top - bottom)),
  };
}

/** Upper bound for a Reels section; a product choice, Reels themselves allow 3 minutes. */
export const REELS_CAP = 90;
export const CANVAS_MIN = 3;
export const CANVAS_MAX = 8;
/** Length of the feature-space crossfade that closes a Canvas loop. */
export const LOOP_FADE = 0.5;

// 9:16 keeps clear of the Reels/TikTok top bar, the caption and buttons at the
// bottom and the icon column on the right; it is symmetric so centred layouts stay centred.
const VERTICAL_SAFE = rect(1080, 1920, 0.15, 0.12, 0.15, 0.25);

export function getPreset(id: PresetId, fps = 30): Preset {
  switch (id) {
    case "reels":
      return {
        id, label: "Reels / TikTok", width: 1080, height: 1920, fps: 30,
        audio: true, text: true, intro: true, loop: false,
        minDuration: 3, maxDuration: REELS_CAP, safeArea: VERTICAL_SAFE,
      };
    case "youtube":
      return {
        id, label: "YouTube", width: 1920, height: 1080, fps: fps === 60 ? 60 : 30,
        audio: true, text: true, intro: true, loop: false,
        minDuration: 1, maxDuration: Infinity, safeArea: rect(1920, 1080, 0.05, 0.05, 0.05, 0.05),
      };
    case "canvas":
      return {
        id, label: "Spotify Canvas", width: 1080, height: 1920, fps: 30,
        audio: false, text: false, intro: false, loop: true,
        minDuration: CANVAS_MIN, maxDuration: CANVAS_MAX, safeArea: VERTICAL_SAFE,
      };
  }
}

export const PRESET_IDS: PresetId[] = ["reels", "youtube", "canvas"];

/** Why the range cannot be exported with this preset, or null when it can. */
export function validateRange(preset: Preset, range: Range, songDuration: number): string | null {
  const length = range.end - range.start;
  if (range.start < 0 || range.end > songDuration + 1e-6) return "The section runs past the song.";
  if (length < preset.minDuration - 1e-6) {
    return `${preset.label} needs at least ${preset.minDuration} s; this section is ${length.toFixed(1)} s.`;
  }
  if (length > preset.maxDuration + 1e-6) {
    return `${preset.label} allows at most ${preset.maxDuration} s; this section is ${length.toFixed(1)} s.`;
  }
  return null;
}

/** Number of frames an export of the range produces. */
export function frameCountFor(preset: Preset, range: Range): number {
  const length = (range.end - range.start) * preset.fps;
  // A loop must have a whole number of frames so the last frame flows into frame 0.
  return preset.loop ? Math.max(1, Math.round(length)) : Math.ceil(length - 1e-9);
}

/**
 * Beat times at the chosen tempo. A tempo near double or half the detected one
 * interpolates or thins the detected beats; any other tempo becomes a grid from the first beat.
 */
export function beatsAtTempo(beats: number[], detectedBpm: number, bpm: number, duration: number): number[] {
  if (!beats.length || !(bpm > 0)) return beats.slice();
  const ratio = bpm / detectedBpm;
  if (Math.abs(ratio - 1) < 0.02) return beats.slice();
  if (Math.abs(ratio - 2) < 0.04) {
    const out: number[] = [];
    for (let i = 0; i < beats.length; i++) {
      out.push(beats[i]);
      if (i + 1 < beats.length) out.push((beats[i] + beats[i + 1]) / 2);
    }
    return out;
  }
  if (Math.abs(ratio - 0.5) < 0.01) return beats.filter((_, i) => i % 2 === 0);
  const period = 60 / bpm;
  const out: number[] = [];
  for (let t = beats[0]; t < duration; t += period) out.push(t);
  return out;
}

/** Bar start times, counting from the beat nearest beatOne. */
export function barStarts(beats: number[], beatsPerBar: number, beatOne: number): number[] {
  if (!beats.length) return [];
  let first = 0;
  for (let i = 1; i < beats.length; i++) {
    if (Math.abs(beats[i] - beatOne) < Math.abs(beats[first] - beatOne)) first = i;
  }
  const bars: number[] = [];
  for (let i = first % beatsPerBar; i < beats.length; i += beatsPerBar) bars.push(beats[i]);
  return bars;
}

/**
 * Canvas loop range: starts on the bar nearest the requested start that leaves room,
 * and spans the most whole bars that fit within 3–8 s. Null when no bar length fits.
 */
export function snapCanvasRange(requestedStart: number, bars: number[]): Range | null {
  const order = bars.map((_, i) => i).sort((a, b) => Math.abs(bars[a] - requestedStart) - Math.abs(bars[b] - requestedStart));
  for (const startIndex of order) {
    let best: Range | null = null;
    for (let j = startIndex + 1; j < bars.length; j++) {
      const length = bars[j] - bars[startIndex];
      if (length > CANVAS_MAX + 1e-6) break;
      if (length >= CANVAS_MIN - 1e-6) best = { start: bars[startIndex], end: bars[j] };
    }
    if (best) return best;
  }
  return null;
}

/** Start of the loudest window of the given length, from per-frame loudness. */
export function loudestStart(level: Float32Array, fps: number, seconds: number): number {
  const n = Math.round(seconds * fps);
  if (level.length <= n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += level[i];
  let best = sum, bestAt = 0;
  for (let i = n; i < level.length; i++) {
    sum += level[i] - level[i - n];
    if (sum > best) { best = sum; bestAt = i - n + 1; }
  }
  return bestAt / fps;
}
