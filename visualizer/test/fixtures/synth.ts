/** Deterministic test signals. */

/** Mulberry32 PRNG returning values in [0, 1). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sine(freq: number, seconds: number, sr = 48000, amp = 0.5): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return out;
}

/** A decaying noise burst starting on every beat, the first at t = 0. */
export function clickTrack(bpm: number, seconds: number, sr = 48000, seed = 1): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.round(seconds * sr));
  const rand = prng(seed);
  const period = (60 / bpm) * sr;
  const length = Math.round(0.03 * sr);
  const tau = 0.005 * sr;
  for (let beat = 0; beat * period < out.length; beat++) {
    const start = Math.round(beat * period);
    for (let i = 0; i < length && start + i < out.length; i++) {
      out[start + i] += 0.8 * (rand() * 2 - 1) * Math.exp(-i / tau);
    }
  }
  return out;
}

/** Beat times in seconds of clickTrack(bpm, seconds). */
export function clickTimes(bpm: number, seconds: number, sr = 48000): number[] {
  const period = (60 / bpm) * sr;
  const times: number[] = [];
  for (let beat = 0; beat * period < Math.round(seconds * sr); beat++) times.push(Math.round(beat * period) / sr);
  return times;
}

export function silence(seconds: number, sr = 48000): Float32Array<ArrayBuffer> {
  return new Float32Array(Math.round(seconds * sr));
}

export function noise(seconds: number, sr = 48000, seed = 1, amp = 0.5): Float32Array<ArrayBuffer> {
  const rand = prng(seed);
  const out = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < out.length; i++) out[i] = amp * (rand() * 2 - 1);
  return out;
}

export function scale(samples: Float32Array, gain: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}
