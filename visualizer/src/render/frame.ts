import { lineAt } from "../lyrics/timeline";
import { LOOP_FADE } from "../presets";
import { BAND_COUNT } from "../types";
import type { ChordAt, FeatureTrack, Frame, FrameFeatures, FrameSamples, Lyrics, Preset, Range, StyleParams } from "../types";

/** Everything that decides how a frame looks, apart from its time. */
export interface Scene {
  track: FeatureTrack;
  beats: number[];        // at the tempo in use (see beatsAtTempo)
  lyrics: Lyrics | null;
  preset: Preset;
  range: Range;
  params: StyleParams;
  title: string;
  artist: string;
  cover: CanvasImageSource | null;
  audio?: { left: Float32Array; right: Float32Array; sampleRate: number } | null;
}

const PULSE_DECAY = 0.16; // seconds for the beat pulse to fall to 1/e
const PEAK_LOOKBACK = 0.4; // seconds of history for peak caps
const PEAK_GRAVITY = 4.5;  // peak-cap fall, in full-heights per second squared
const MOOD_WINDOW = 0.4;   // seconds of band history behind the colour
const ENERGY_WINDOW = 3;   // seconds of loudness behind the section energy
const ECHO_DELAY = 0.12;   // seconds the spectrum trail lags

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Last index with beats[i] <= t, or -1. */
function beatIndexAt(beats: number[], t: number): number {
  let lo = 0, hi = beats.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

function pulseAt(beats: number[], t: number): { pulse: number; beatPhase: number; beatIndex: number; sinceBeat: number } {
  const i = beatIndexAt(beats, t);
  if (i < 0) return { pulse: 0, beatPhase: 0, beatIndex: -1, sinceBeat: Infinity };
  const since = t - beats[i];
  const interval = i + 1 < beats.length ? beats[i + 1] - beats[i] : i > 0 ? beats[i] - beats[i - 1] : 0.5;
  return { pulse: Math.exp(-since / PULSE_DECAY), beatPhase: clamp(since / interval, 0, 1), beatIndex: i, sinceBeat: since };
}

/** Mean of a per-frame series over the window seconds up to pos. */
function windowMean(series: Float32Array, fps: number, pos: number, window: number): number {
  const end = Math.floor(pos);
  const start = Math.max(0, end - Math.round(window * fps) + 1);
  let sum = 0;
  for (let i = start; i <= end; i++) sum += series[i];
  return sum / (end - start + 1);
}

function spectrumAtPos(track: FeatureTrack, pos: number): Float32Array {
  const p = clamp(pos, 0, track.frameCount - 1);
  const i0 = Math.floor(p), i1 = Math.min(i0 + 1, track.frameCount - 1), f = p - i0;
  const out = new Float32Array(track.bins);
  for (let b = 0; b < track.bins; b++) out[b] = track.spectrum[i0 * track.bins + b] * (1 - f) + track.spectrum[i1 * track.bins + b] * f;
  return out;
}

/** Each bin's highest recent value, falling under gravity since it was reached. */
function peaksAt(track: FeatureTrack, pos: number, current: Float32Array): Float32Array {
  const peaks = Float32Array.from(current);
  const lookback = Math.round(PEAK_LOOKBACK * track.fps);
  const base = Math.floor(pos);
  for (let k = 1; k <= lookback && base - k >= 0; k++) {
    const age = (pos - (base - k)) / track.fps;
    const fall = 0.5 * PEAK_GRAVITY * age * age;
    const row = (base - k) * track.bins;
    for (let b = 0; b < track.bins; b++) {
      const v = track.spectrum[row + b] - fall;
      if (v > peaks[b]) peaks[b] = v;
    }
  }
  return peaks;
}

/** Band levels averaged over the MOOD_WINDOW before pos. */
function moodAt(track: FeatureTrack, pos: number): number[] {
  const n = Math.max(1, Math.round(MOOD_WINDOW * track.fps));
  const end = Math.floor(pos);
  const start = Math.max(0, end - n + 1);
  return track.bands.map((band) => {
    let sum = 0;
    for (let i = start; i <= end; i++) sum += band[i];
    return sum / (end - start + 1);
  });
}

function chromaAt(track: FeatureTrack, pos: number): Float32Array {
  const i = Math.round(clamp(pos, 0, track.frameCount - 1));
  return track.chroma.subarray(i * 12, i * 12 + 12);
}

function chordAt(track: FeatureTrack, t: number): ChordAt {
  const chords = track.chords;
  let lo = 0, hi = chords.length - 1, found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (chords[mid].time <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const c = chords[found];
  return { index: found, root: c.root, minor: c.minor, since: t - c.time, level: c.level };
}

const KICK_DECAY = 0.2; // seconds for a kick's envelope to fall to 1/e

function kickAt(track: FeatureTrack, t: number): { kick: number; kickIndex: number; sinceKick: number } {
  const kicks = track.kicks;
  let lo = 0, hi = kicks.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (kicks[mid].time <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (found < 0) return { kick: 0, kickIndex: -1, sinceKick: Infinity };
  let kick = 0;
  for (let k = found; k >= 0 && t - kicks[k].time < KICK_DECAY * 5; k--) kick = Math.max(kick, kicks[k].strength * Math.exp(-(t - kicks[k].time) / KICK_DECAY));
  return { kick, kickIndex: found, sinceKick: t - kicks[found].time };
}

/** Features at song time t, interpolated between analysis frames. */
export function featuresAt(track: FeatureTrack, beats: number[], t: number): FrameFeatures {
  const pos = clamp(t * track.fps, 0, track.frameCount - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(i0 + 1, track.frameCount - 1);
  const f = pos - i0;
  const mix = (a: Float32Array) => a[i0] * (1 - f) + a[i1] * f;
  const spectrum = spectrumAtPos(track, pos);
  const bands: number[] = [];
  for (let b = 0; b < BAND_COUNT; b++) bands.push(mix(track.bands[b]));
  return {
    level: mix(track.level), bands, mood: moodAt(track, pos), spectrum, peaks: peaksAt(track, pos, spectrum),
    energy: windowMean(track.level, track.fps, pos, ENERGY_WINDOW),
    flow: mix(track.flow),
    echo: spectrumAtPos(track, pos - ECHO_DELAY * track.fps),
    chroma: chromaAt(track, pos),
    chord: chordAt(track, t),
    ...kickAt(track, t),
    ...pulseAt(beats, t),
  };
}

function blend(a: FrameFeatures, b: FrameFeatures, w: number): FrameFeatures {
  const lerp = (x: number, y: number) => x + (y - x) * w;
  const spectrum = new Float32Array(a.spectrum.length);
  const peaks = new Float32Array(a.peaks.length);
  const echo = new Float32Array(a.echo.length);
  for (let i = 0; i < spectrum.length; i++) {
    spectrum[i] = lerp(a.spectrum[i], b.spectrum[i]);
    peaks[i] = lerp(a.peaks[i], b.peaks[i]);
    echo[i] = lerp(a.echo[i], b.echo[i]);
  }
  return {
    level: lerp(a.level, b.level),
    bands: a.bands.map((v, i) => lerp(v, b.bands[i])),
    mood: a.mood.map((v, i) => lerp(v, b.mood[i])),
    spectrum,
    peaks,
    echo,
    energy: lerp(a.energy, b.energy),
    flow: a.flow,
    pulse: lerp(a.pulse, b.pulse),
    beatPhase: w < 0.5 ? a.beatPhase : b.beatPhase,
    beatIndex: w < 0.5 ? a.beatIndex : b.beatIndex,
    sinceBeat: w < 0.5 ? a.sinceBeat : b.sinceBeat,
    chroma: w < 0.5 ? a.chroma : b.chroma,
    chord: w < 0.5 ? a.chord : b.chord,
    kick: lerp(a.kick, b.kick),
    kickIndex: w < 0.5 ? a.kickIndex : b.kickIndex,
    sinceKick: w < 0.5 ? a.sinceKick : b.sinceKick,
  };
}

/** The frame at index within the scene's range; a pure function of its inputs. */
export function buildFrame(scene: Scene, index: number): Frame {
  const { track, beats, preset, range } = scene;
  const duration = range.end - range.start;
  const local = index / preset.fps;
  const t = range.start + local;
  let features = featuresAt(track, beats, t);
  if (preset.loop) {
    // Over the last LOOP_FADE seconds, lean toward the audio just before the loop
    // start, so the final frame matches frame 0.
    const w = smoothstep((local - (duration - LOOP_FADE)) / LOOP_FADE);
    if (w > 0) features = blend(features, featuresAt(track, beats, t - duration), w);
  }
  const showLyrics = preset.text && scene.params.showLyrics !== false && scene.lyrics !== null;
  return {
    index, t, local, duration,
    width: preset.width, height: preset.height, safeArea: preset.safeArea,
    preset, features,
    lyric: showLyrics ? lineAt(scene.lyrics!, t) : null,
    hasLyrics: showLyrics && scene.lyrics!.lines.some((l) => l.text !== ""),
    title: scene.title, artist: scene.artist, cover: scene.cover,
    params: scene.params,
    samples: samplesAt(scene, t),
    track, beats, range,
    lyrics: showLyrics ? scene.lyrics : null,
  };
}

const SAMPLE_WINDOW = 32768; // about 0.7 s at 48 kHz: enough for Signal's tunnel of the recent past

/** The song's samples just before t, without copying. */
function samplesAt(scene: Scene, t: number): FrameSamples | null {
  const a = scene.audio;
  if (!a) return null;
  const end = Math.max(SAMPLE_WINDOW, Math.min(a.left.length, Math.round(t * a.sampleRate)));
  return { left: a.left.subarray(end - SAMPLE_WINDOW, end), right: a.right.subarray(end - SAMPLE_WINDOW, end), sampleRate: a.sampleRate };
}
