import type { LyricLine, Lyrics } from "../types";

const TIME_TAG = /^\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
const META_TAG = /^\[([A-Za-z#]+):(.*)\]$/;

function tagMs(min: string, sec: string, frac: string | undefined): number {
  const fracMs = frac ? Math.round(Number(frac) * 10 ** (3 - frac.length)) : 0;
  return Number(min) * 60000 + Number(sec) * 1000 + fracMs;
}

/** Parses LRC text into time-sorted lines; times are in seconds, at millisecond precision. */
export function parseLrc(src: string): Lyrics {
  const rows = src.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const timed: { ms: number; text: string }[] = [];
  let offsetMs = 0;
  let title: string | undefined;
  let artist: string | undefined;

  for (const raw of rows) {
    let rest = raw.trim();
    const stamps: number[] = [];
    let m: RegExpExecArray | null;
    while ((m = TIME_TAG.exec(rest))) {
      stamps.push(tagMs(m[1], m[2], m[3]));
      rest = rest.slice(m[0].length);
    }
    if (stamps.length > 0) {
      const text = rest.trim();
      for (const ms of stamps) timed.push({ ms, text });
      continue;
    }
    const meta = META_TAG.exec(rest);
    if (!meta) continue;
    const key = meta[1].toLowerCase();
    const value = meta[2].trim();
    if (key === "ti") title = value;
    else if (key === "ar") artist = value;
    else if (key === "offset") {
      const n = Number(value);
      if (Number.isFinite(n)) offsetMs = Math.round(n);
    }
  }

  const lines: LyricLine[] = timed
    .map(({ ms, text }) => ({ time: Math.max(0, ms - offsetMs) / 1000, text }))
    .sort((a, b) => a.time - b.time);

  const out: Lyrics = { lines };
  if (title !== undefined) out.title = title;
  if (artist !== undefined) out.artist = artist;
  return out;
}

function stamp(time: number): string {
  const cs = Math.max(0, Math.round(time * 100));
  const mm = String(Math.floor(cs / 6000)).padStart(2, "0");
  const ss = String(Math.floor(cs / 100) % 60).padStart(2, "0");
  const xx = String(cs % 100).padStart(2, "0");
  return `[${mm}:${ss}.${xx}]`;
}

/** Writes `[ti:]` and `[ar:]` when present, then one `[mm:ss.xx]text` row per line. */
export function serializeLrc(l: Lyrics): string {
  const rows: string[] = [];
  if (l.title !== undefined) rows.push(`[ti:${l.title}]`);
  if (l.artist !== undefined) rows.push(`[ar:${l.artist}]`);
  for (const line of l.lines) rows.push(stamp(line.time) + line.text);
  return rows.join("\n") + "\n";
}
