import { describe, expect, it } from "vitest";
import { parseLrc, serializeLrc } from "../../src/lyrics/lrc";
import { lineAt } from "../../src/lyrics/timeline";
import { TapSync } from "../../src/lyrics/tapsync";
import type { Lyrics } from "../../src/types";

const RICH = [
  "\uFEFF[ti:Ya Habibi]",
  "[ar:Prisma]",
  "[al:Some Album]",
  "[by:someone]",
  "[offset:+250]",
  "an untimed line",
  "[00:05.50][01:10.25]  Chorus line  ",
  "[00:12.34]وحشتني يا حبيبي",
  "[00:20.00]",
  "[00:25.10]Canción del corazón, señor",
].join("\r\n");

describe("parseLrc", () => {
  it("expands tags, applies offset and metadata, and sorts", () => {
    const l = parseLrc(RICH);
    expect(l.title).toBe("Ya Habibi");
    expect(l.artist).toBe("Prisma");
    expect(l.lines).toEqual([
      { time: 5.25, text: "Chorus line" },
      { time: 12.09, text: "وحشتني يا حبيبي" },
      { time: 19.75, text: "" },
      { time: 24.85, text: "Canción del corazón, señor" },
      { time: 70, text: "Chorus line" },
    ]);
  });

  it("round-trips through serializeLrc", () => {
    const once = parseLrc(RICH);
    expect(parseLrc(serializeLrc(once))).toEqual(once);
  });

  it("accepts tag format variants", () => {
    const l = parseLrc(
      ["[00:01]a", "[00:02.5]b", "[00:03.25]c", "[00:04.125]d", "[1:05.50]e", "[61:00.00]f"].join("\n"),
    );
    expect(l.lines.map((x) => x.time)).toEqual([1, 2.5, 3.25, 4.125, 65.5, 3660]);
    expect(l.title).toBeUndefined();
  });

  it("subtracts a negative offset as a delay", () => {
    expect(parseLrc("[offset:-500]\n[00:01.00]a").lines[0].time).toBe(1.5);
  });

  it("sorts equal times stably", () => {
    const l = parseLrc("[00:02.00]x\n[00:01.00]a\n[00:01.00]b");
    expect(l.lines.map((x) => x.text)).toEqual(["a", "b", "x"]);
  });
});

describe("serializeLrc", () => {
  it("writes metadata first and rounds to centiseconds", () => {
    const out = serializeLrc({
      title: "T",
      artist: "A",
      lines: [
        { time: 1.234, text: "one" },
        { time: 2.005, text: "" },
        { time: 3725.999, text: "late" },
      ],
    });
    expect(out).toBe("[ti:T]\n[ar:A]\n[00:01.23]one\n[00:02.01]\n[62:06.00]late\n");
  });
});

describe("lineAt", () => {
  const lyrics: Lyrics = {
    lines: [
      { time: 10, text: "first" },
      { time: 12, text: "second" },
      { time: 14, text: "" },
      { time: 16, text: "third" },
      { time: 30, text: "x".repeat(40) },
    ],
  };

  it("returns null before the first line", () => {
    expect(lineAt(lyrics, 9.999)).toBeNull();
  });

  it("switches lines at exact boundaries", () => {
    expect(lineAt(lyrics, 10)).toMatchObject({ index: 0, text: "first", next: "second", progress: 0 });
    expect(lineAt(lyrics, 12)).toMatchObject({ index: 1, text: "second", progress: 0 });
  });

  it("returns null on a gap line", () => {
    expect(lineAt(lyrics, 14)).toBeNull();
    expect(lineAt(lyrics, 15.9)).toBeNull();
  });

  it("skips gap lines for next", () => {
    expect(lineAt(lyrics, 13)?.next).toBe("third");
  });

  it("sweeps progress from 0 to 1 across the line", () => {
    expect(lineAt(lyrics, 10)?.progress).toBe(0);
    expect(lineAt(lyrics, 11)?.progress).toBeCloseTo(0.5);
    expect(lineAt(lyrics, 11.999)?.progress).toBeGreaterThan(0.99);
  });

  it("gives the last line a duration from its length", () => {
    // 40 chars * 0.08 s = 3.2 s
    const last = lyrics.lines.length - 1;
    expect(lineAt(lyrics, 31.6)).toMatchObject({ index: last, next: null });
    expect(lineAt(lyrics, 31.6)?.progress).toBeCloseTo(0.5);
    expect(lineAt(lyrics, 33.2)?.progress).toBe(1);
    expect(lineAt(lyrics, 33.7)).not.toBeNull();
    expect(lineAt(lyrics, 33.71)).toBeNull();
  });

  it("clamps the last-line duration between 2 s and 6 s", () => {
    const short: Lyrics = { lines: [{ time: 0, text: "hi" }] };
    expect(lineAt(short, 1)?.progress).toBeCloseTo(0.5);
    const long: Lyrics = { lines: [{ time: 0, text: "x".repeat(200) }] };
    expect(lineAt(long, 3)?.progress).toBeCloseTo(0.5);
  });

  it("drops a line held into a long silence, per maxHold", () => {
    // "third" is 5 chars, so its sung end is 16 + 2 = 18 s; the next line is 12 s later.
    expect(lineAt(lyrics, 17)?.progress).toBeCloseTo(0.5);
    expect(lineAt(lyrics, 18.5)?.text).toBe("third");
    expect(lineAt(lyrics, 18.51)).toBeNull();
    expect(lineAt(lyrics, 18.51, { maxHold: 20 })).toMatchObject({ text: "third" });
    expect(lineAt(lyrics, 23, { maxHold: 20 })?.progress).toBeCloseTo(0.5);
  });
});

describe("TapSync", () => {
  it("records taps in order, including gap rows", () => {
    const s = new TapSync(["one", "", "two"]);
    expect(s.index).toBe(0);
    s.tap(1);
    s.tap(2);
    expect(s.done).toBe(false);
    s.tap(3);
    expect(s.done).toBe(true);
    s.tap(4);
    expect(s.toLyrics({ title: "T" })).toEqual({
      title: "T",
      lines: [
        { time: 1, text: "one" },
        { time: 2, text: "" },
        { time: 3, text: "two" },
      ],
    });
  });

  it("undo removes the last tap", () => {
    const s = new TapSync(["a", "b", "c"]);
    s.tap(1);
    s.tap(2);
    s.undo();
    expect(s.index).toBe(1);
    expect(s.toLyrics().lines).toEqual([{ time: 1, text: "a" }]);
    s.tap(5);
    expect(s.toLyrics().lines[1]).toEqual({ time: 5, text: "b" });
  });

  it("fromLyrics is fully tapped", () => {
    const l: Lyrics = { title: "T", artist: "A", lines: [{ time: 1, text: "a" }, { time: 2, text: "b" }] };
    const s = TapSync.fromLyrics(l);
    expect(s.done).toBe(true);
    expect(s.index).toBe(2);
    expect(s.toLyrics()).toEqual(l);
  });

  it("nudge and setTime clamp between neighbours and at 0", () => {
    const s = TapSync.fromLyrics({ lines: [{ time: 1, text: "a" }, { time: 2, text: "b" }, { time: 3, text: "c" }] });
    s.nudge(1, 0.05);
    expect(s.toLyrics().lines[1].time).toBeCloseTo(2.05);
    s.nudge(1, 5);
    expect(s.toLyrics().lines[1].time).toBeCloseTo(2.999);
    s.setTime(1, 0);
    expect(s.toLyrics().lines[1].time).toBeCloseTo(1.001);
    s.nudge(0, -10);
    expect(s.toLyrics().lines[0].time).toBe(0);
    s.setTime(2, 100);
    expect(s.toLyrics().lines[2].time).toBe(100);
  });
});
