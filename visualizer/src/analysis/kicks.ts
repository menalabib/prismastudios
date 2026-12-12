import type { Kick } from "../types";

// Kick drums: sharp jumps in the energy below 150 Hz, so styles can move on the drums
// themselves rather than on the tempo grid, which keeps ticking through drumless passages.

/** How far below the song's loud low end a hit may be and still count, in dB. */
const FLOOR_DB = 16;
/** Seconds of context for the threshold a rise must clear. */
const CONTEXT = 1.5;
/** Shortest gap between two kicks, in seconds. */
const MIN_GAP = 0.11;
/** A kick falls at least DECAY_DB within DECAY_TIME seconds of its rise. */
const DECAY_DB = 4;
const DECAY_TIME = 0.16;

/**
 * Kicks from the low band's power per hop: rises in level over about 25 ms that stand
 * clear of the recent rises around them, from a low end that is loud for this song.
 */
export function detectKicks(lowPower: Float32Array, hopSec: number): Kick[] {
  const n = lowPower.length;
  if (n < 4) return [];
  const db = new Float32Array(n);
  for (let h = 0; h < n; h++) db[h] = 10 * Math.log10(lowPower[h] + 1e-12);
  const sorted = Float32Array.from(db).sort();
  const loud = sorted[Math.floor(0.95 * (n - 1))];
  const rise = new Float32Array(n);
  for (let h = 2; h < n; h++) rise[h] = Math.max(0, db[h] - Math.max(db[h - 1], db[h - 2]));
  const half = Math.max(2, Math.round(CONTEXT / 2 / hopSec));
  const peakHalf = Math.max(1, Math.round(0.035 / hopSec));
  const minGap = Math.max(1, Math.round(MIN_GAP / hopSec));
  const picked: { h: number; v: number }[] = [];
  const window: number[] = [];
  for (let h = 2; h < n; h++) {
    const v = rise[h];
    if (v < 3) continue;
    let isMax = true;
    for (let j = Math.max(0, h - peakHalf); j <= Math.min(n - 1, h + peakHalf); j++) {
      if (rise[j] > v || (rise[j] === v && j < h)) { isMax = false; break; }
    }
    if (!isMax) continue;
    // The hit itself, just after the rise, must be near the song's loud low end.
    let peak = -Infinity;
    for (let j = h; j <= Math.min(n - 1, h + 3); j++) peak = Math.max(peak, db[j]);
    if (peak < loud - FLOOR_DB) continue;
    // A drum dies away fast; a bass or piano note holds.
    const later = Math.min(n - 1, h + Math.round(DECAY_TIME / hopSec));
    if (peak - db[later] < DECAY_DB) continue;
    window.length = 0;
    for (let j = Math.max(2, h - half); j <= Math.min(n - 1, h + half); j++) if (rise[j] > 0.5) window.push(rise[j]);
    window.sort((a, b) => a - b);
    const typical = window.length ? window[Math.floor(window.length * 0.75)] : 0;
    if (v < Math.max(4, typical * 1.4)) continue;
    const last = picked[picked.length - 1];
    if (last && h - last.h < minGap) {
      if (v > last.v) picked[picked.length - 1] = { h, v };
      continue;
    }
    picked.push({ h, v });
  }
  if (!picked.length) return [];
  const strong = picked.map((p) => p.v).sort((a, b) => a - b)[Math.floor(0.9 * (picked.length - 1))];
  return picked.map((p) => ({ time: p.h * hopSec, strength: Math.min(1, 0.35 + (0.65 * p.v) / strong) }));
}
