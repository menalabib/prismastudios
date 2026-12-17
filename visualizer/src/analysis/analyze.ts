import { BAND_COUNT, BAND_EDGES, type FeatureTrack } from "../types";
import { estimateTempo, OnsetDetector, pickOnsets, trackBeats } from "./beats";
import { hann, RealFFT } from "./fft";
import { analyzeHarmony } from "./harmony";
import { detectKicks } from "./kicks";
import { STEM_BINS, STEM_MAX_HZ, STEM_MIN_HZ, energyMap, separateStems } from "./stems";
import { attackRelease } from "./smooth";

export const FFT_SIZE = 2048;
export const HOP_SIZE = 512;
export const DEFAULT_BINS = 64;
export const PEAK_COUNT = 2000;

const SPECTRUM_MIN_HZ = 20;
const SPECTRUM_MAX_HZ = 16000;
/** Display range of the spectrum below its loud reference, in dB. */
const SPECTRUM_RANGE_DB = 42;
/** Tilt that lifts the highs so a typical mix reads level across the bins, in dB per octave from 1 kHz. */
const SPECTRUM_TILT_DB = 3;
/** Power below this is treated as digital silence. */
const POWER_FLOOR = 1e-12;
const NORM_PERCENTILE = 0.98;

export interface AnalyzeOptions {
  fps: number;
  bins?: number;
}

/** Value at quantile q of the values above `floor`; 0 if there are none. */
/** How far a bin is pushed past its recent average when it rises or falls. */
const TRANSIENT_GAIN = 0.7;
/** Time constant of that recent average, in seconds. */
const TRANSIENT_TAU = 0.8;

/** In place: each bin moves further from its slow running average, so hits stand out over held notes. */
function emphasiseTransients(spec: Float32Array, bins: number, fps: number): void {
  const k = 1 - Math.exp(-1 / (TRANSIENT_TAU * fps));
  const avg = new Float32Array(bins);
  for (let i = 0; i < spec.length; i += bins) {
    for (let b = 0; b < bins; b++) {
      const v = spec[i + b];
      const e = v + TRANSIENT_GAIN * (v - avg[b]);
      avg[b] += (v - avg[b]) * k;
      spec[i + b] = v === 0 ? 0 : e > 1 ? 1 : e > 0 ? e : 0;
    }
  }
}

/** Weight of a bin's own loud reference against the song's when scaling the spectrum. */
const OWN_REF_WEIGHT = 0.7;

/** NORM_PERCENTILE of the finite dB values at offset, offset + stride, ...; -Infinity if none. */
function dbPercentile(db: Float32Array, offset: number, stride: number): number {
  const values: number[] = [];
  for (let i = offset; i < db.length; i += stride) if (db[i] > -Infinity) values.push(db[i]);
  if (!values.length) return -Infinity;
  values.sort((a, b) => a - b);
  return values[Math.min(values.length - 1, Math.floor(NORM_PERCENTILE * (values.length - 1)))];
}

/** Seconds of "music time": a clock that runs at a third of real time in silence and faster as the song gets louder. */
function musicClock(level: Float32Array, fps: number): Float32Array {
  const out = new Float32Array(level.length);
  let t = 0;
  for (let i = 0; i < level.length; i++) {
    t += (0.35 + 1.3 * level[i]) / fps;
    out[i] = t;
  }
  return out;
}

function percentile(values: Float32Array, q: number, floor = 0): number {
  let count = 0;
  for (let i = 0; i < values.length; i++) if (values[i] > floor) count++;
  if (count === 0) return 0;
  const sorted = new Float32Array(count);
  for (let i = 0, j = 0; i < values.length; i++) if (values[i] > floor) sorted[j++] = values[i];
  sorted.sort();
  return sorted[Math.min(count - 1, Math.floor(q * (count - 1)))];
}

/** values / percentile, clamped to 0..1; all zeros when the reference is 0. */
function normalise(values: Float32Array): Float32Array {
  const ref = percentile(values, NORM_PERCENTILE);
  const out = new Float32Array(values.length);
  if (!(ref > 0)) return out;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] / ref;
    out[i] = v > 1 ? 1 : v < 0 ? 0 : v;
  }
  return out;
}

/** Per display bin, the FFT bins and weights that make up its power. */
function spectrumMap(bins: number, sampleRate: number): { start: Int32Array; idx: Int32Array; w: Float64Array } {
  const df = sampleRate / FFT_SIZE;
  const maxK = FFT_SIZE / 2;
  const start = new Int32Array(bins + 1);
  const idx: number[] = [];
  const w: number[] = [];
  const ratio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
  for (let b = 0; b < bins; b++) {
    start[b] = idx.length;
    const lo = SPECTRUM_MIN_HZ * ratio ** (b / bins);
    const hi = SPECTRUM_MIN_HZ * ratio ** ((b + 1) / bins);
    const k0 = Math.ceil(lo / df);
    const k1 = Math.min(maxK, Math.ceil(hi / df) - 1);
    if (k1 >= k0) {
      for (let k = k0; k <= k1; k++) {
        idx.push(k);
        w.push(1 / (k1 - k0 + 1));
      }
    } else {
      const pos = Math.min(maxK, Math.sqrt(lo * hi) / df);
      const k = Math.min(maxK - 1, Math.floor(pos));
      const frac = pos - k;
      idx.push(k, k + 1);
      w.push(1 - frac, frac);
    }
  }
  start[bins] = idx.length;
  return { start, idx: Int32Array.from(idx), w: Float64Array.from(w) };
}

/** Hop range [lo, hi) that falls in the window of video frame i; one nearest hop when the window holds none. */
function hopRange(i: number, fps: number, hopSec: number, hops: number): [number, number] {
  let lo = Math.ceil((i - 0.5) / fps / hopSec);
  let hi = Math.ceil((i + 0.5) / fps / hopSec);
  lo = Math.max(0, lo);
  hi = Math.min(hops, hi);
  if (hi <= lo) {
    const h = Math.min(hops - 1, Math.max(0, Math.round(i / fps / hopSec)));
    return [h, h + 1];
  }
  return [lo, hi];
}

function computePeaks(samples: Float32Array): Float32Array {
  const count = Math.min(PEAK_COUNT, samples.length);
  const peaks = new Float32Array(count);
  for (let p = 0; p < count; p++) {
    const a = Math.floor((p * samples.length) / count);
    const b = Math.floor(((p + 1) * samples.length) / count);
    let m = 0;
    for (let i = a; i < b; i++) {
      const v = Math.abs(samples[i]);
      if (v > m) m = v;
    }
    peaks[p] = m;
  }
  return peaks;
}

/** The lowest band's power per hop. */
function lowPower(hopBands: Float32Array, hops: number): Float32Array {
  const out = new Float32Array(hops);
  for (let h = 0; h < hops; h++) out[h] = hopBands[h * BAND_COUNT];
  return out;
}

/** Analyses mono samples into per-video-frame features, onsets, beats and tempo. */
export function analyze(samples: Float32Array, sampleRate: number, opts: AnalyzeOptions): FeatureTrack {
  const fps = opts.fps;
  const bins = opts.bins ?? DEFAULT_BINS;
  const len = samples.length;
  const duration = len / sampleRate;
  const frameCount = Math.ceil(duration * fps);
  const hopSec = HOP_SIZE / sampleRate;
  const hops = len > 0 ? Math.floor((len - 1) / HOP_SIZE) + 1 : 0;
  const nk = FFT_SIZE / 2 + 1;

  const window = hann(FFT_SIZE);
  let wsum = 0;
  for (let i = 0; i < FFT_SIZE; i++) wsum += window[i];
  const magScale = 2 / wsum;
  const fft = new RealFFT(FFT_SIZE);
  const frame = new Float64Array(FFT_SIZE);
  const re = new Float64Array(nk);
  const im = new Float64Array(nk);
  const mag = new Float64Array(nk);
  const power = new Float64Array(nk);

  const df = sampleRate / FFT_SIZE;
  const bandOf = new Int8Array(nk).fill(-1);
  for (let k = 0; k < nk; k++) {
    const f = k * df;
    for (let b = 0; b < BAND_COUNT; b++) if (f >= BAND_EDGES[b] && f < BAND_EDGES[b + 1]) bandOf[k] = b;
  }
  const map = spectrumMap(bins, sampleRate);
  const stemMap = energyMap(STEM_BINS, sampleRate, FFT_SIZE, STEM_MIN_HZ, STEM_MAX_HZ);
  const hopStem = new Float32Array(hops * STEM_BINS);

  const hopBands = new Float32Array(hops * BAND_COUNT);
  const hopSpec = new Float32Array(hops * bins);
  const env = new Float32Array(hops);
  const onset = new OnsetDetector(nk);

  for (let h = 0; h < hops; h++) {
    const offset = h * HOP_SIZE - FFT_SIZE / 2;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = offset + i;
      frame[i] = s >= 0 && s < len ? samples[s] * window[i] : 0;
    }
    fft.forward(frame, re, im);
    for (let k = 0; k < nk; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * magScale;
      mag[k] = m;
      power[k] = m * m;
    }
    env[h] = onset.push(mag);
    const bb = h * BAND_COUNT;
    for (let k = 0; k < nk; k++) {
      const b = bandOf[k];
      if (b >= 0) hopBands[bb + b] += power[k];
    }
    for (let b = 0; b < STEM_BINS; b++) {
      let p = 0;
      for (let j = stemMap.start[b]; j < stemMap.start[b + 1]; j++) p += power[stemMap.idx[j]] * stemMap.w[j];
      hopStem[h * STEM_BINS + b] = Math.sqrt(p);
    }
    const sb = h * bins;
    for (let b = 0; b < bins; b++) {
      let p = 0;
      for (let j = map.start[b]; j < map.start[b + 1]; j++) p += power[map.idx[j]] * map.w[j];
      hopSpec[sb + b] = p;
    }
  }

  const rms = new Float32Array(frameCount);
  const bandEnergy: Float32Array[] = [];
  for (let b = 0; b < BAND_COUNT; b++) bandEnergy.push(new Float32Array(frameCount));
  const specPower = new Float32Array(frameCount * bins);
  for (let i = 0; i < frameCount; i++) {
    const s0 = Math.max(0, Math.ceil(((i - 0.5) / fps) * sampleRate));
    const s1 = Math.min(len, Math.ceil(((i + 0.5) / fps) * sampleRate));
    let sq = 0;
    for (let s = s0; s < s1; s++) sq += samples[s] * samples[s];
    rms[i] = s1 > s0 ? Math.sqrt(sq / (s1 - s0)) : 0;

    const [lo, hi] = hopRange(i, fps, hopSec, hops);
    const inv = 1 / (hi - lo);
    for (let b = 0; b < BAND_COUNT; b++) {
      let e = 0;
      for (let h = lo; h < hi; h++) e += hopBands[h * BAND_COUNT + b];
      bandEnergy[b][i] = e * inv;
    }
    for (let b = 0; b < bins; b++) {
      let p = 0;
      for (let h = lo; h < hi; h++) p += hopSpec[h * bins + b];
      specPower[i * bins + b] = p * inv;
    }
  }

  const tilt = new Float64Array(bins);
  const ratio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ;
  for (let b = 0; b < bins; b++) {
    const centre = SPECTRUM_MIN_HZ * ratio ** ((b + 0.5) / bins);
    tilt[b] = SPECTRUM_TILT_DB * Math.log2(centre / 1000);
  }
  const specDb = new Float32Array(specPower.length);
  for (let i = 0; i < specPower.length; i++) {
    const p = specPower[i];
    specDb[i] = p > POWER_FLOOR ? 10 * Math.log10(p) + tilt[i % bins] : -Infinity;
  }
  // Each bin is scaled against its own loud reference, pulled toward the song's,
  // so every bar moves across its range without flattening the mix's real shape.
  const songRef = dbPercentile(specDb, 0, 1);
  const specNorm = new Float32Array(specPower.length);
  if (songRef > -Infinity) {
    for (let b = 0; b < bins; b++) {
      const own = dbPercentile(specDb, b, bins);
      const ref = own > -Infinity ? OWN_REF_WEIGHT * own + (1 - OWN_REF_WEIGHT) * songRef : songRef;
      const floor = ref - SPECTRUM_RANGE_DB;
      for (let i = b; i < specDb.length; i += bins) {
        const v = (specDb[i] - floor) / SPECTRUM_RANGE_DB;
        specNorm[i] = v > 1 ? 1 : v > 0 ? v : 0;
      }
    }
  }
  emphasiseTransients(specNorm, bins, fps);
  const spectrum = attackRelease(specNorm, bins, fps);

  const bpm = estimateTempo(env, hopSec);

  const level = normalise(rms);
  const beats = trackBeats(env, hopSec, bpm);
  const harmony = analyzeHarmony(samples, sampleRate, fps, frameCount, beats, level);
  return {
    fps,
    frameCount,
    duration,
    sampleRate,
    rms,
    bandEnergy,
    level,
    flow: musicClock(level, fps),
    bands: bandEnergy.map(normalise),
    bins,
    spectrum,
    onsets: pickOnsets(env, hopSec),
    beats,
    bpm,
    peaks: computePeaks(samples),
    chroma: harmony.chroma,
    chords: harmony.chords,
    kicks: detectKicks(lowPower(hopBands, hops), hopSec),
    stems: separateStems(hopStem, hops, hopSec),
  };
}
