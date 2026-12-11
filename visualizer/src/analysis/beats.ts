/**
 * Onsets, tempo and beats from a per-hop onset-strength envelope.
 * Hop h of the envelope describes the analysis frame centred at h * hopSec.
 */

/** Gain inside log(1 + gain * magnitude), with magnitudes scaled so a full-scale sine is 1. */
const LOG_GAIN = 1000;

/**
 * Hops between the centre of the frame where the flux peaks and the transient that caused it.
 * A centred 2048-point window sees a transient before it reaches the centre.
 */
const ONSET_LAG_HOPS = 0.6;

const MIN_BPM = 70;
const MAX_BPM = 180;
const PRIOR_BPM = 110;
const PRIOR_OCTAVES = 1;
const TIGHTNESS = 100;

/** Bins either side of the previous frame's maximum filter, which keeps vibrato from reading as onsets. */
const MAX_FILTER_BINS = 2;

/**
 * Half-wave-rectified spectral flux of log magnitudes, one frame at a time, against a
 * frequency-max-filtered previous frame (SuperFlux style).
 */
export class OnsetDetector {
  private readonly prev: Float64Array;
  private readonly cur: Float64Array;

  constructor(bins: number) {
    this.prev = new Float64Array(bins);
    this.cur = new Float64Array(bins);
  }

  /** Takes the magnitudes of the next frame and returns its flux; the first frame is compared with silence. */
  push(mag: Float64Array): number {
    const prev = this.prev;
    const cur = this.cur;
    const n = cur.length;
    for (let k = 0; k < n; k++) cur[k] = Math.log1p(LOG_GAIN * mag[k]);
    let flux = 0;
    for (let k = 1; k < n; k++) {
      let ref = 0;
      for (let j = Math.max(0, k - MAX_FILTER_BINS); j <= Math.min(n - 1, k + MAX_FILTER_BINS); j++) {
        if (prev[j] > ref) ref = prev[j];
      }
      const d = cur[k] - ref;
      if (d > 0) flux += d;
    }
    prev.set(cur);
    return flux;
  }
}

function mean(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return a.length ? s / a.length : 0;
}

function std(a: ArrayLike<number>, m: number): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
  return a.length ? Math.sqrt(s / a.length) : 0;
}

/** Offset of a parabola's vertex through (-1, a), (0, b), (1, c), in -0.5..0.5. */
function parabolicOffset(a: number, b: number, c: number): number {
  const den = a - 2 * b + c;
  if (den >= 0) return 0;
  const p = (0.5 * (a - c)) / den;
  return p > 0.5 ? 0.5 : p < -0.5 ? -0.5 : p;
}

function peakTime(env: ArrayLike<number>, h: number, hopSec: number): number {
  const off = h > 0 && h < env.length - 1 ? parabolicOffset(env[h - 1], env[h], env[h + 1]) : 0;
  return (h + off + ONSET_LAG_HOPS) * hopSec;
}

/** Onset times in seconds: local maxima above a moving median plus mean, at least ~50 ms apart. */
export function pickOnsets(env: Float32Array, hopSec: number): number[] {
  const n = env.length;
  const m = mean(env);
  const s = std(env, m);
  if (n < 2 || !(s > 0)) return [];
  const delta = 0.5 * s;
  const half = Math.max(1, Math.round(0.1 / hopSec));
  const peakHalf = Math.max(1, Math.round(0.03 / hopSec));
  const minGap = Math.max(1, Math.round(0.05 / hopSec));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + env[i];
  const win = new Float64Array(2 * half + 1);
  const picked: number[] = [];
  for (let h = 0; h < n; h++) {
    const v = env[h];
    if (v <= 0) continue;
    let isMax = true;
    for (let j = Math.max(0, h - peakHalf); j <= Math.min(n - 1, h + peakHalf); j++) {
      if (env[j] > v || (env[j] === v && j < h)) { isMax = false; break; }
    }
    if (!isMax) continue;
    const lo = Math.max(0, h - half);
    const hi = Math.min(n - 1, h + half);
    const count = hi - lo + 1;
    const localMean = (prefix[hi + 1] - prefix[lo]) / count;
    const w = win.subarray(0, count);
    for (let j = 0; j < count; j++) w[j] = env[lo + j];
    w.sort();
    const median = w[count >> 1];
    if (v < Math.max(median, localMean) + delta) continue;
    const last = picked.length ? picked[picked.length - 1] : -Infinity;
    if (h - last < minGap) {
      if (v > env[last]) picked[picked.length - 1] = h;
      continue;
    }
    picked.push(h);
  }
  return picked.map((h) => peakTime(env, h, hopSec));
}

/** Envelope with its local mean removed, negatives clipped, and scaled to unit deviation. */
function normaliseForTempo(env: Float32Array, hopSec: number): Float64Array | null {
  const n = env.length;
  const half = Math.max(1, Math.round(0.5 / hopSec));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + env[i];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    const d = env[i] - (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    out[i] = d > 0 ? d : 0;
  }
  const s = std(out, mean(out));
  if (!(s > 0)) return null;
  for (let i = 0; i < n; i++) out[i] /= s;
  return out;
}

/** Tempo in BPM by autocorrelation over 70–180 BPM with a log-Gaussian prior; 0 if there is no pulse. */
export function estimateTempo(env: Float32Array, hopSec: number): number {
  const x = normaliseForTempo(env, hopSec);
  if (!x) return 0;
  const n = x.length;
  const m = mean(x);
  const minLag = Math.max(1, Math.floor(60 / MAX_BPM / hopSec));
  const maxLag = Math.ceil(60 / MIN_BPM / hopSec);
  if (maxLag + 1 >= n) return 0;
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += (x[i] - m) * (x[i - lag] - m);
    ac[lag] = s / (n - lag);
  }
  let best = -1;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (ac[lag] < ac[lag - 1] || ac[lag] < ac[lag + 1]) continue;
    const bpm = 60 / (lag * hopSec);
    if (bpm < MIN_BPM || bpm > MAX_BPM) continue;
    const z = Math.log2(bpm / PRIOR_BPM) / PRIOR_OCTAVES;
    const score = ac[lag] * Math.exp(-0.5 * z * z);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  if (best < 0 || !(bestScore > 0)) return 0;
  const lag = best + parabolicOffset(ac[best - 1], ac[best], ac[best + 1]);
  return 60 / (lag * hopSec);
}

/** Beat times in seconds by dynamic programming (Ellis 2007) at a given tempo. */
export function trackBeats(env: Float32Array, hopSec: number, bpm: number): number[] {
  const x = normaliseForTempo(env, hopSec);
  if (!x || !(bpm > 0)) return [];
  const n = x.length;
  const period = 60 / bpm / hopSec;

  const sigma = period / 32;
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const kernel = new Float64Array(2 * radius + 1);
  for (let j = -radius; j <= radius; j++) kernel[j + radius] = Math.exp(-0.5 * (j / sigma) ** 2);
  const local = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -radius; j <= radius; j++) {
      const k = i + j;
      if (k >= 0 && k < n) s += kernel[j + radius] * x[k];
    }
    local[i] = s;
  }

  const minBack = Math.max(1, Math.round(period / 2));
  const maxBack = Math.round(2 * period);
  const cost = new Float64Array(maxBack + 1);
  for (let d = minBack; d <= maxBack; d++) cost[d] = -TIGHTNESS * Math.log(d / period) ** 2;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    let best = -Infinity;
    let arg = -1;
    for (let d = minBack; d <= maxBack && t - d >= 0; d++) {
      const v = score[t - d] + cost[d];
      if (v > best) {
        best = v;
        arg = t - d;
      }
    }
    if (arg >= 0 && best > 0) {
      score[t] = local[t] + best;
      back[t] = arg;
    } else {
      score[t] = local[t];
    }
  }

  let end = n - 1;
  for (let t = Math.max(0, n - Math.ceil(period)); t < n; t++) if (score[t] > score[end]) end = t;
  const path: number[] = [];
  for (let t = end; t >= 0; t = back[t]) path.push(t);
  path.reverse();

  let rms = 0;
  for (const t of path) rms += local[t] * local[t];
  rms = Math.sqrt(rms / Math.max(1, path.length));
  let first = 0;
  let last = path.length - 1;
  while (first <= last && local[path[first]] < 0.5 * rms) first++;
  while (last >= first && local[path[last]] < 0.5 * rms) last--;

  const beats: number[] = [];
  for (let i = first; i <= last; i++) {
    const t = path[i];
    const off = t > 0 && t < n - 1 ? parabolicOffset(local[t - 1], local[t], local[t + 1]) : 0;
    beats.push((t + off + ONSET_LAG_HOPS) * hopSec);
  }
  return beats;
}
