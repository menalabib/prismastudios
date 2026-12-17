import type { Stems } from "../types";

// An estimate of three tracks from the finished mix: the hits, the lead (voice and melody), and
// everything held underneath (bass and chords). Hits are told from held sound by median filtering
// the spectrogram along time and along frequency (Fitzgerald, 2010); the lead is what moves
// within the mids, the rest is what stays still.

export const STEM_BINS = 96;
export const STEM_MIN_HZ = 40;
export const STEM_MAX_HZ = 12000;

/** Below this a hit is told from a held note by how far it rises above its recent level. */
const LOW_HZ = 150;
const LEAD_LO_HZ = 200;
const LEAD_HI_HZ = 5000;
/** Hops either side for the time median: short for most bins, longer where a kick's tail would otherwise fill it. */
const FAST_HALF = 12;
const LOW_HALF = 20;
/** Hops either side for the median that finds what stays still in the mids (about half a second). */
const HELD_HALF = 40;
/** Width of the frequency median, in Hz either side, kept within these many bins. */
const FREQ_HZ = 80;
const FREQ_MIN_BINS = 4;
const FREQ_MAX_BINS = 12;
const GAMMA = 0.7;
const NORM_PERCENTILE = 0.98;

/** Per log bin, the FFT bins that fall in it and the share of each bin's energy that does. */
export function energyMap(bins: number, sampleRate: number, fftSize: number, minHz: number, maxHz: number): { start: Int32Array; idx: Int32Array; w: Float64Array } {
  const df = sampleRate / fftSize;
  const nk = fftSize / 2 + 1;
  const ratio = maxHz / minHz;
  const start = new Int32Array(bins + 1);
  const idx: number[] = [];
  const w: number[] = [];
  for (let b = 0; b < bins; b++) {
    start[b] = idx.length;
    const lo = minHz * ratio ** (b / bins), hi = minHz * ratio ** ((b + 1) / bins);
    for (let k = Math.max(0, Math.floor(lo / df - 0.5)); k <= Math.min(nk - 1, Math.ceil(hi / df + 0.5)); k++) {
      const overlap = Math.min(hi, (k + 0.5) * df) - Math.max(lo, (k - 0.5) * df);
      if (overlap > 0) { idx.push(k); w.push(overlap / df); }
    }
  }
  start[bins] = idx.length;
  return { start, idx: Int32Array.from(idx), w: Float64Array.from(w) };
}

/** Median over time of each chosen bin, in a window of 2·half + 1 hops, kept sorted as it slides. */
function medianOverTime(src: Float32Array, hops: number, bins: number, bin: (b: number) => boolean, half: (b: number) => number, out: Float32Array): void {
  const win = new Float32Array(2 * Math.max(LOW_HALF, FAST_HALF, HELD_HALF) + 2);
  for (let b = 0; b < bins; b++) {
    if (!bin(b)) continue;
    const h = half(b);
    let n = 0;
    const slot = (v: number) => {
      let lo = 0, hi = n;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (win[mid] < v) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const add = (v: number) => { const at = slot(v); win.copyWithin(at + 1, at, n); win[at] = v; n++; };
    const remove = (v: number) => { const at = slot(v); win.copyWithin(at, at + 1, n); n--; };
    for (let t = 0; t < Math.min(hops, h); t++) add(src[t * bins + b]);
    for (let t = 0; t < hops; t++) {
      if (t + h < hops) add(src[(t + h) * bins + b]);
      if (t - h - 1 >= 0) remove(src[(t - h - 1) * bins + b]);
      out[t * bins + b] = win[n >> 1];
    }
  }
}

function percentile(values: Float32Array, q: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))] : 0;
}

/** Each envelope scaled so the song's loud passages reach 1, then lifted a little so quiet ones still show. */
function shape(power: Float64Array): Float32Array {
  const amp = new Float32Array(power.length);
  for (let i = 0; i < power.length; i++) amp[i] = Math.sqrt(power[i]);
  const ref = percentile(amp, NORM_PERCENTILE);
  if (!(ref > 0)) return new Float32Array(power.length);
  for (let i = 0; i < amp.length; i++) amp[i] = Math.min(1, amp[i] / ref) ** GAMMA;
  return amp;
}

/** Splits the song into three tracks from its amplitude per hop in STEM_BINS log-spaced bands. */
export function separateStems(amp: Float32Array, hops: number, hopSec: number): Stems {
  const bins = STEM_BINS;
  const ratio = STEM_MAX_HZ / STEM_MIN_HZ;
  const freq = (b: number) => STEM_MIN_HZ * ratio ** ((b + 0.5) / bins);
  const low = (b: number) => freq(b) < LOW_HZ;
  const lead = (b: number) => freq(b) >= LEAD_LO_HZ && freq(b) < LEAD_HI_HZ;
  // A band's width in Hz sets how many bins the frequency median spans.
  const freqHalf = (b: number) => {
    const width = freq(b) * (ratio ** (1 / bins) - 1);
    return Math.max(FREQ_MIN_BINS, Math.min(FREQ_MAX_BINS, Math.round(FREQ_HZ / width)));
  };

  const timeMed = new Float32Array(hops * bins);
  medianOverTime(amp, hops, bins, () => true, (b) => (low(b) ? LOW_HALF : FAST_HALF), timeMed);

  const harm = new Float32Array(hops * bins);
  const drums = new Float64Array(hops), music = new Float64Array(hops), voice = new Float64Array(hops);
  const win = new Float32Array(2 * FREQ_MAX_BINS + 1);
  for (let t = 0; t < hops; t++) {
    const row = t * bins;
    for (let b = 0; b < bins; b++) {
      const m = amp[row + b], h = timeMed[row + b];
      let h2: number, p2: number;
      if (low(b)) {
        // Whatever rises above the bin's recent level is a hit; what stays under it is held.
        h2 = Math.min(m, h) ** 2;
        p2 = Math.max(0, m * m - h * h);
      } else {
        const half = freqHalf(b);
        let n = 0;
        for (let j = Math.max(0, b - half); j <= Math.min(bins - 1, b + half); j++) {
          const v = amp[row + j];
          let at = n;
          while (at > 0 && win[at - 1] > v) { win[at] = win[at - 1]; at--; }
          win[at] = v; n++;
        }
        const p = win[n >> 1];
        // Soft masks, so the two parts always add back to the bin.
        const hh = h * h, pp = p * p + 1e-12;
        const mh = hh / (hh + pp);
        h2 = m * m * mh;
        p2 = m * m * (1 - mh);
      }
      drums[t] += p2;
      if (lead(b)) harm[row + b] = Math.sqrt(h2);
      else music[t] += h2;
    }
  }

  // In the mids, what holds still goes with the music and what moves is the lead.
  const held = new Float32Array(hops * bins);
  medianOverTime(harm, hops, bins, lead, () => HELD_HALF, held);
  for (let t = 0; t < hops; t++) {
    const row = t * bins;
    for (let b = 0; b < bins; b++) {
      if (!lead(b)) continue;
      const h = harm[row + b], s = Math.min(h, held[row + b]);
      music[t] += s * s;
      voice[t] += h * h - s * s;
    }
  }
  return { rate: 1 / hopSec, voice: shape(voice), music: shape(music), drums: shape(drums) };
}
