/** Per-frame exponential coefficients for a time constant in seconds at a given frame rate. */
export function smoothingCoeff(seconds: number, fps: number): number {
  return seconds > 0 ? 1 - Math.exp(-1 / (seconds * fps)) : 1;
}

/**
 * Attack/release smoothing of a frame-major matrix (frames × width), along time.
 * Rising values follow the attack constant, falling values the release constant.
 */
export function attackRelease(
  data: Float32Array,
  width: number,
  fps: number,
  attackSec = 0.03,
  releaseSec = 0.25,
): Float32Array {
  const a = smoothingCoeff(attackSec, fps);
  const r = smoothingCoeff(releaseSec, fps);
  const out = new Float32Array(data.length);
  const frames = width > 0 ? data.length / width : 0;
  const state = new Float64Array(width);
  for (let f = 0; f < frames; f++) {
    const base = f * width;
    for (let j = 0; j < width; j++) {
      const x = data[base + j];
      const y = state[j];
      const v = y + (x > y ? a : r) * (x - y);
      state[j] = v;
      out[base + j] = v;
    }
  }
  return out;
}
