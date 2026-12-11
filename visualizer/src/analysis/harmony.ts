import type { Chord } from "../types";
import { hann, RealFFT } from "./fft";

// Which notes are sounding, and where the harmony changes: for styles that turn chords into shapes and colour.

/** Long enough to tell neighbouring semitones apart down to about 100 Hz. */
const CHROMA_FFT = 8192;
const CHROMA_HOP = 2048;
const MIN_HZ = 98;    // G2
const MAX_HZ = 4200;
/** Seconds of chroma averaged for the per-frame value. */
const CHROMA_SMOOTH = 0.5;
/** Cost of changing chord between neighbouring beats, against a template match of 0..1. */
const SWITCH_COST = 0.22;
/** Below this share of the loudest beat, a beat is too quiet to name a chord and keeps the last one. */
const QUIET = 0.04;

/** Twelve note strengths per hop, each hop scaled so its strongest note is 1. */
function chromaHops(samples: Float32Array, sampleRate: number): { chroma: Float32Array; power: Float32Array; hops: number } {
  const len = samples.length;
  const hops = len > 0 ? Math.floor((len - 1) / CHROMA_HOP) + 1 : 0;
  const nk = CHROMA_FFT / 2 + 1;
  const window = hann(CHROMA_FFT);
  const fft = new RealFFT(CHROMA_FFT);
  const frame = new Float64Array(CHROMA_FFT);
  const re = new Float64Array(nk), im = new Float64Array(nk);
  const df = sampleRate / CHROMA_FFT;
  // Each FFT bin shares its energy between the two nearest semitones.
  const k0 = Math.ceil(MIN_HZ / df), k1 = Math.min(nk - 1, Math.floor(MAX_HZ / df));
  const pcA = new Int8Array(nk), pcB = new Int8Array(nk), wA = new Float32Array(nk);
  for (let k = k0; k <= k1; k++) {
    const midi = 69 + 12 * Math.log2((k * df) / 440);
    const lo = Math.floor(midi), f = midi - lo;
    pcA[k] = ((lo % 12) + 12) % 12;
    pcB[k] = (((lo + 1) % 12) + 12) % 12;
    wA[k] = 1 - f;
  }
  const chroma = new Float32Array(hops * 12);
  const power = new Float32Array(hops);
  const c = new Float64Array(12);
  for (let h = 0; h < hops; h++) {
    const offset = h * CHROMA_HOP - CHROMA_FFT / 2;
    for (let i = 0; i < CHROMA_FFT; i++) {
      const s = offset + i;
      frame[i] = s >= 0 && s < len ? samples[s] * window[i] : 0;
    }
    fft.forward(frame, re, im);
    c.fill(0);
    let total = 0;
    for (let k = k0; k <= k1; k++) {
      // Magnitude, not power, so a loud bass note doesn't drown the chord above it.
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      c[pcA[k]] += m * wA[k];
      c[pcB[k]] += m * (1 - wA[k]);
      total += m * m;
    }
    let max = 0;
    for (let p = 0; p < 12; p++) if (c[p] > max) max = c[p];
    if (max > 0) for (let p = 0; p < 12; p++) chroma[h * 12 + p] = c[p] / max;
    power[h] = total;
  }
  return { chroma, power, hops };
}

/** The 24 major and minor triads, as unit vectors over the 12 notes. */
function templates(): Float32Array[] {
  const out: Float32Array[] = [];
  for (const minor of [false, true]) {
    for (let root = 0; root < 12; root++) {
      const t = new Float32Array(12);
      t[root] = 1;
      t[(root + (minor ? 3 : 4)) % 12] = 0.8;
      t[(root + 7) % 12] = 0.8;
      let n = 0;
      for (let p = 0; p < 12; p++) n += t[p] * t[p];
      for (let p = 0; p < 12; p++) t[p] /= Math.sqrt(n);
      out.push(t);
    }
  }
  return out;
}

/** Beat boundaries to name chords over: the beats, or half-second steps when there are none. */
function steps(beats: number[], duration: number): number[] {
  if (beats.length >= 4) return [0, ...beats.filter((b) => b > 0.05 && b < duration - 0.05), duration];
  const out: number[] = [];
  for (let t = 0; t < duration; t += 0.5) out.push(t);
  out.push(duration);
  return out;
}

export interface Harmony {
  chroma: Float32Array; // frameCount * 12, 0..1, smoothed
  chords: Chord[];
}

/**
 * Chroma per video frame, and the song's chords: each beat is matched against the major
 * and minor triads, and a Viterbi pass keeps a chord until the music clearly moves on.
 */
export function analyzeHarmony(samples: Float32Array, sampleRate: number, fps: number, frameCount: number, beats: number[], level: Float32Array): Harmony {
  const { chroma: hopChroma, power, hops } = chromaHops(samples, sampleRate);
  const hopSec = CHROMA_HOP / sampleRate;
  const duration = samples.length / sampleRate;

  const chroma = new Float32Array(frameCount * 12);
  const half = CHROMA_SMOOTH / 2;
  for (let i = 0; i < frameCount; i++) {
    const t = i / fps;
    const h0 = Math.max(0, Math.floor((t - half) / hopSec)), h1 = Math.min(hops - 1, Math.ceil((t + half) / hopSec));
    let max = 0;
    for (let h = h0; h <= h1; h++) for (let p = 0; p < 12; p++) chroma[i * 12 + p] += hopChroma[h * 12 + p];
    for (let p = 0; p < 12; p++) max = Math.max(max, chroma[i * 12 + p]);
    if (max > 0) for (let p = 0; p < 12; p++) chroma[i * 12 + p] /= max;
  }

  const bounds = steps(beats, duration);
  const n = bounds.length - 1;
  if (n <= 0 || hops === 0) return { chroma, chords: [{ time: 0, root: 0, minor: false, level: 0 }] };
  const tpl = templates();
  const score = new Float32Array(n * 24);
  const loud = new Float32Array(n);
  let loudest = 0;
  const v = new Float64Array(12);
  for (let s = 0; s < n; s++) {
    const h0 = Math.max(0, Math.floor(bounds[s] / hopSec)), h1 = Math.min(hops, Math.max(h0 + 1, Math.floor(bounds[s + 1] / hopSec)));
    v.fill(0);
    let e = 0;
    for (let h = h0; h < h1; h++) {
      for (let p = 0; p < 12; p++) v[p] += hopChroma[h * 12 + p];
      e += power[h];
    }
    loud[s] = e / (h1 - h0);
    loudest = Math.max(loudest, loud[s]);
    let norm = 0;
    for (let p = 0; p < 12; p++) norm += v[p] * v[p];
    norm = Math.sqrt(norm) || 1;
    for (let c = 0; c < 24; c++) {
      let dot = 0;
      for (let p = 0; p < 12; p++) dot += v[p] * tpl[c][p];
      score[s * 24 + c] = dot / norm;
    }
  }
  // Quiet beats can't name a chord: they score every chord alike, so the path holds the last one.
  for (let s = 0; s < n; s++) if (loud[s] < loudest * QUIET) for (let c = 0; c < 24; c++) score[s * 24 + c] = 0.5;

  const best = new Float64Array(24), next = new Float64Array(24);
  const from = new Int8Array(n * 24);
  for (let c = 0; c < 24; c++) best[c] = score[c];
  for (let s = 1; s < n; s++) {
    let top = 0;
    for (let c = 1; c < 24; c++) if (best[c] > best[top]) top = c;
    for (let c = 0; c < 24; c++) {
      const stay = best[c], move = best[top] - SWITCH_COST;
      from[s * 24 + c] = stay >= move ? c : top;
      next[c] = Math.max(stay, move) + score[s * 24 + c];
    }
    best.set(next);
  }
  const path = new Int8Array(n);
  let c = 0;
  for (let k = 1; k < 24; k++) if (best[k] > best[c]) c = k;
  for (let s = n - 1; s >= 0; s--) { path[s] = c; c = from[s * 24 + c]; }

  const chords: Chord[] = [];
  for (let s = 0; s < n; s++) {
    if (s > 0 && path[s] === path[s - 1]) continue;
    chords.push({ time: s === 0 ? 0 : bounds[s], root: path[s] % 12, minor: path[s] >= 12, level: 0 });
  }
  // Each chord's loudness over its length, so styles can tell a quiet verse chord from a chorus one.
  for (let k = 0; k < chords.length; k++) {
    const a = Math.floor(chords[k].time * fps), b = Math.min(frameCount, Math.max(a + 1, Math.floor((k + 1 < chords.length ? chords[k + 1].time : duration) * fps)));
    let sum = 0;
    for (let i = a; i < b; i++) sum += level[i];
    chords[k].level = sum / Math.max(1, b - a);
  }
  return { chroma, chords };
}
