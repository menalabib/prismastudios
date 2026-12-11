import type { ActiveLyric, Lyrics } from "../types";

const DEFAULT_MAX_HOLD = 4;
const HOLD_TAIL = 0.5;

/** Estimated sung length of a line with nothing after it to bound it. */
function estimatedDuration(text: string): number {
  return Math.min(6, Math.max(2, text.length * 0.08));
}

/** Index of the last line with time <= t, or -1. */
function lastAtOrBefore(lyrics: Lyrics, t: number): number {
  const lines = lyrics.lines;
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * The line shown at song time t, or null during a gap, before the first line, or once a
 * line followed by a long silence has been held past its estimated end.
 */
export function lineAt(lyrics: Lyrics, t: number, opts?: { maxHold?: number }): ActiveLyric | null {
  const maxHold = opts?.maxHold ?? DEFAULT_MAX_HOLD;
  const lines = lyrics.lines;
  const index = lastAtOrBefore(lyrics, t);
  if (index < 0) return null;
  const line = lines[index];
  if (line.text === "") return null;

  const following = lines[index + 1];
  const sungEnd = line.time + estimatedDuration(line.text);
  let end: number, until: number;
  if (!following || following.time - sungEnd > maxHold) {
    end = sungEnd;
    until = Math.min(end + HOLD_TAIL, following ? following.time : Infinity);
    if (t > until) return null;
  } else {
    end = until = following.time;
  }
  const handover = !!following && following.text !== "" && until === following.time;

  let next: string | null = null;
  for (let i = index + 1; i < lines.length; i++) {
    if (lines[i].text !== "") {
      next = lines[i].text;
      break;
    }
  }

  const before = lines[index - 1];
  const prev = before && before.text !== "" ? before.text : null;
  const progress = Math.min(1, Math.max(0, (t - line.time) / (end - line.time)));
  return { index, text: line.text, prev, next, start: line.time, end, until, handover, progress };
}
