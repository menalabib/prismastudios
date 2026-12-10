import { readFileSync } from "node:fs";

/** Reads a PCM or float WAV file into per-channel float arrays. */
export function readWav(path: string): { sampleRate: number; channels: Float32Array[] } {
  const b = readFileSync(path);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${path} is not a WAV file`);
  let p = 12;
  let fmt: { tag: number; ch: number; rate: number; bits: number } | null = null;
  let data: Buffer | null = null;
  while (p + 8 <= b.length) {
    const id = b.toString("ascii", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === "fmt ") {
      let tag = b.readUInt16LE(p + 8);
      if (tag === 0xfffe) tag = b.readUInt16LE(p + 8 + 24); // WAVE_FORMAT_EXTENSIBLE subformat
      fmt = { tag, ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    }
    if (id === "data") { data = b.subarray(p + 8, Math.min(b.length, p + 8 + size)); break; }
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error(`${path}: no fmt or data chunk`);
  const bps = fmt.bits / 8, frame = bps * fmt.ch, n = Math.floor(data.length / frame);
  const channels = Array.from({ length: fmt.ch }, () => new Float32Array(n));
  const f = fmt;
  const read = (o: number): number => {
    if (f.tag === 3 && f.bits === 32) return data!.readFloatLE(o);
    if (f.bits === 16) return data!.readInt16LE(o) / 32768;
    if (f.bits === 24) return data!.readIntLE(o, 3) / 8388608;
    if (f.bits === 32) return data!.readInt32LE(o) / 2147483648;
    throw new Error(`unsupported WAV format ${JSON.stringify(f)}`);
  };
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) channels[c][i] = read(i * frame + c * bps);
  return { sampleRate: fmt.rate, channels };
}
