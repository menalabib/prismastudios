import type { Lyrics } from "../types";

const MIN_SPACING = 0.001;

/**
 * Lyric rows and their times. Each row has its own optional time, so rows can be
 * edited, retimed or re-tapped without disturbing the others.
 */
export class TapSync {
  private readonly texts: string[];
  private readonly times: (number | null)[];
  private readonly meta: { title?: string; artist?: string } = {};
  private cursor = 0;
  private readonly history: { row: number; before: number | null }[] = [];

  /** One row per pasted line; an empty string is an instrumental gap row. */
  constructor(texts: string[], times: readonly (number | null)[] = []) {
    this.texts = texts.slice();
    this.times = texts.map((_, i) => times[i] ?? null);
  }

  /** Builds a fully tapped state from existing lyrics. */
  static fromLyrics(l: Lyrics): TapSync {
    const s = new TapSync(l.lines.map((line) => line.text), l.lines.map((line) => line.time));
    s.cursor = l.lines.length;
    if (l.title !== undefined) s.meta.title = l.title;
    if (l.artist !== undefined) s.meta.artist = l.artist;
    return s;
  }

  /** The rows as pasted, gaps included. */
  get rows(): readonly string[] {
    return this.texts;
  }

  /** Each row's time, or null where it has none yet. */
  get timings(): readonly (number | null)[] {
    return this.times;
  }

  /** The next row a tap times. */
  get index(): number {
    return this.cursor;
  }

  get done(): boolean {
    return this.cursor >= this.texts.length;
  }

  /** Starts tapping at row from; earlier rows keep their times. */
  startAt(from: number): void {
    this.cursor = Math.max(0, Math.min(from, this.texts.length));
    this.history.length = 0;
  }

  /** Times the next row at t. Later rows timed at or before t lose their time. */
  tap(t: number): void {
    if (this.done) return;
    const row = this.cursor;
    this.history.push({ row, before: this.times[row] });
    this.times[row] = t;
    for (let i = row + 1; i < this.times.length; i++) {
      const later = this.times[i];
      if (later !== null && later <= t) this.times[i] = null;
    }
    this.cursor++;
  }

  /** Takes back the last tap, giving that row its earlier time. */
  undo(): void {
    const last = this.history.pop();
    if (!last) return;
    this.times[last.row] = last.before;
    this.cursor = last.row;
  }

  /** Shifts row i by deltaSeconds, clamped between its timed neighbours and at 0. */
  nudge(i: number, deltaSeconds: number): void {
    const t = this.times[i];
    if (t === null || t === undefined) return;
    this.setTime(i, t + deltaSeconds);
  }

  /** Sets row i to t, clamped between its timed neighbours and at 0. */
  setTime(i: number, t: number): void {
    if (i < 0 || i >= this.times.length) return;
    const [lo, hi] = this.bounds(i);
    this.times[i] = Math.min(Math.max(t, lo, 0), hi);
  }

  /** Removes row i's time. */
  clearTime(i: number): void {
    if (i >= 0 && i < this.times.length) this.times[i] = null;
  }

  /** The earliest and latest time row i can take without passing a timed neighbour. */
  bounds(i: number): [number, number] {
    let lo = 0, hi = Infinity;
    for (let k = i - 1; k >= 0; k--) {
      const v = this.times[k];
      if (v !== null) { lo = v + MIN_SPACING; break; }
    }
    for (let k = i + 1; k < this.times.length; k++) {
      const v = this.times[k];
      if (v !== null) { hi = v - MIN_SPACING; break; }
    }
    return [lo, hi];
  }

  /** The timed rows as lyrics; meta overrides any title and artist from fromLyrics. */
  toLyrics(meta?: { title?: string; artist?: string }): Lyrics {
    const lines: Lyrics["lines"] = [];
    this.times.forEach((time, i) => {
      if (time !== null) lines.push({ time, text: this.texts[i].trim() });
    });
    const out: Lyrics = { lines };
    const title = meta?.title ?? this.meta.title;
    const artist = meta?.artist ?? this.meta.artist;
    if (title !== undefined) out.title = title;
    if (artist !== undefined) out.artist = artist;
    return out;
  }
}

/**
 * Times for newRows taken from oldRows/oldTimes. Rows before and after the edited stretch
 * keep their times; inside it, rows keep theirs by position when no rows were added or
 * removed there, and new rows start untimed.
 */
export function carryTimes(oldRows: readonly string[], oldTimes: readonly (number | null)[], newRows: readonly string[]): (number | null)[] {
  let head = 0;
  while (head < oldRows.length && head < newRows.length && oldRows[head] === newRows[head]) head++;
  let tail = 0;
  while (
    tail < oldRows.length - head && tail < newRows.length - head &&
    oldRows[oldRows.length - 1 - tail] === newRows[newRows.length - 1 - tail]
  ) tail++;
  const out: (number | null)[] = newRows.map(() => null);
  for (let i = 0; i < head; i++) out[i] = oldTimes[i] ?? null;
  for (let k = 1; k <= tail; k++) out[newRows.length - k] = oldTimes[oldRows.length - k] ?? null;
  const oldMid = oldRows.length - head - tail, newMid = newRows.length - head - tail;
  // A stretch with the same number of rows was edited in place: keep its times.
  if (oldMid === newMid) for (let k = 0; k < newMid; k++) out[head + k] = oldTimes[head + k] ?? null;
  return out;
}
