export const ANALYSIS_RATE = 48000;

export interface Song {
  buffer: AudioBuffer; // decoded at 48 kHz
  mono: Float32Array;
  duration: number;
}

export async function decodeSong(data: ArrayBuffer): Promise<Song> {
  const ctx = new OfflineAudioContext(2, 1, ANALYSIS_RATE);
  let buffer: AudioBuffer;
  try {
    buffer = await ctx.decodeAudioData(data);
  } catch {
    throw new Error("This browser can't decode that file. Try WAV, MP3 or M4A.");
  }
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += ch[i] / buffer.numberOfChannels;
  }
  return { buffer, mono, duration: buffer.duration };
}

const FADE_IN = 0.05;
const FADE_OUT = 0.3;

/** Stereo copy of [start, end), with short fades where the cut is inside the song. */
export function sliceAudio(source: AudioBuffer, start: number, end: number): AudioBuffer {
  const rate = source.sampleRate;
  const from = Math.max(0, Math.round(start * rate));
  const to = Math.min(source.length, Math.round(end * rate));
  const length = Math.max(1, to - from);
  const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: rate });
  const fadeIn = from > 0 ? Math.round(FADE_IN * rate) : 0;
  const fadeOut = to < source.length ? Math.round(FADE_OUT * rate) : 0;
  for (let c = 0; c < 2; c++) {
    const src = source.getChannelData(Math.min(c, source.numberOfChannels - 1));
    const dst = out.getChannelData(c);
    dst.set(src.subarray(from, to));
    for (let i = 0; i < fadeIn && i < length; i++) dst[i] *= i / fadeIn;
    for (let i = 0; i < fadeOut && i < length; i++) dst[length - 1 - i] *= i / fadeOut;
  }
  return out;
}
