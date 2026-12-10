import type { Lyrics } from "../types";

const MIN_SPACING = 0.001;

/** Tap-to-sync state: rows from the pasted lyrics, timed in order by taps. */
export class TapSync {
  private readonly texts: string[];
  private readonly times: number[] = [];
  private readonly meta: { title?: string; artist?: string } = {};

  /** One row per pasted line; an empty string is an instrumental gap row. */
  constructor(texts: string[]) {
    this.texts = texts.slice();
  }

  /** Builds a fully tapped state from existing lyrics. */
  static fromLyrics(l: Lyrics): TapSync {
    const s = new TapSync(l.lines.map((line) => line.text));
    for (const line of l.lines) s.times.push(line.time);
    if (l.title !== undefined) s.meta.title = l.title;
    if (l.artist !== undefined) s.meta.artist = l.artist;
    return s;
  }

  /** The rows as pasted, gaps included. */
  get rows(): readonly string[] {
    return this.texts;
  }

  /** Times of the rows tapped so far, in row order. */
  get timings(): readonly number[] {
    return this.times;
  }

  /** The next row to tap. */
  get index(): number {
    return this.times.length;
  }

  get done(): boolean {
    return this.times.length >= this.texts.length;
  }

  /** Assigns t to the next untimed row; ignored once every row is timed. */
  tap(t: number): void {
    if (this.done) return;
    this.times.push(t);
  }

  /** Removes the last tap. */
  undo(): void {
    this.times.pop();
  }

  /** Shifts line i by deltaSeconds, clamped between its neighbours and at 0. */
  nudge(i: number, deltaSeconds: number): void {
    if (i < 0 || i >= this.times.length) return;
    this.setTime(i, this.times[i] + deltaSeconds);
  }

  /** Sets line i to t, clamped between its neighbours and at 0. */
  setTime(i: number, t: number): void {
    if (i < 0 || i >= this.times.length) return;
    const lo = i > 0 ? this.times[i - 1] + MIN_SPACING : 0;
    const hi = i + 1 < this.times.length ? this.times[i + 1] - MIN_SPACING : Infinity;
    this.times[i] = Math.min(Math.max(t, lo, 0), hi);
  }

  /** The timed rows as lyrics; meta overrides any title and artist from fromLyrics. */
  toLyrics(meta?: { title?: string; artist?: string }): Lyrics {
    const out: Lyrics = {
      lines: this.times.map((time, i) => ({ time, text: this.texts[i].trim() })),
    };
    const title = meta?.title ?? this.meta.title;
    const artist = meta?.artist ?? this.meta.artist;
    if (title !== undefined) out.title = title;
    if (artist !== undefined) out.artist = artist;
    return out;
  }
}
