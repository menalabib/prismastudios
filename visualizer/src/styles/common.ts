import { ARABIC_FONT, DISPLAY_FONT, ease } from "../brand";
import type { Frame } from "../types";
import { makeCanvas } from "./palette";

// Pieces every style shares: time that loops cleanly, the intro/outro envelope, text helpers and the film finish.

export const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
export const LYRIC_FONT = `"Avenir Next", "Helvetica Neue", system-ui, sans-serif`;
export const TAU = Math.PI * 2;

export function clamp(x: number, lo = 0, hi = 1): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Mulberry32: small seeded PRNG so bokeh and grain repeat exactly. */
export function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- time ---------- */

/**
 * Clock for ambient motion. In a loop, each angular speed becomes the nearest whole
 * number of cycles per loop (possibly none), so the last frame flows into the first.
 */
export interface Clock { t: number; speed(radPerSec: number): number }

export function clockFor(frame: Frame): Clock {
  if (!frame.preset.loop) return { t: frame.t, speed: (w) => w };
  const d = frame.duration;
  return { t: frame.local, speed: (w) => (Math.round((w * d) / TAU) * TAU) / d };
}

export function wave(clock: Clock, periodSeconds: number, phase = 0): number {
  return Math.sin(clock.t * clock.speed(TAU / periodSeconds) + phase);
}

/** Intro rise, outro fade, and when text appears; all 1 in a loop. */
export function envelope(frame: Frame): { intro: number; outro: number; text: number } {
  if (!frame.preset.intro) return { intro: 1, outro: 1, text: 1 };
  return {
    intro: ease(clamp(frame.local / 2)),
    outro: 1 - ease(clamp((frame.local - (frame.duration - 2)) / 2)),
    text: ease(clamp((frame.local - 0.8) / 1.4)),
  };
}

/* ---------- text ---------- */

export function displayFont(text: string, weight: number, size: number): string {
  return ARABIC.test(text)
    ? `${weight} ${size}px "${ARABIC_FONT}", "${DISPLAY_FONT}", sans-serif`
    : `${weight} ${size}px "${DISPLAY_FONT}", "${ARABIC_FONT}", sans-serif`;
}

export /** A line wrapped in parentheses is a backing vocal. */
function isBacking(text: string): boolean {
  return /^\(.*\)$/.test(text.trim());
}

/* ---------- finish ---------- */

let grainTile: ReturnType<typeof makeCanvas> | null = null;

function getGrainTile(): ReturnType<typeof makeCanvas> {
  if (grainTile) return grainTile;
  const size = 256;
  const tile = makeCanvas(size, size);
  const g = tile.getContext("2d") as CanvasRenderingContext2D;
  const img = g.createImageData(size, size);
  const rand = prng(1337);
  for (let i = 0; i < size * size; i++) {
    const v = (rand() * 255) | 0;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainTile = tile;
  return tile;
}

export function drawFinish(ctx: CanvasRenderingContext2D, frame: Frame, outro: number, vignette = true): void {
  const { width: W, height: H } = frame;
  const grain = Number(frame.params.grain ?? 0.5);
  if (grain > 0) {
    const rand = prng(frame.index * 7919 + 17);
    const pattern = ctx.createPattern(getGrainTile() as CanvasImageSource, "repeat")!;
    pattern.setTransform(new DOMMatrix().translate(Math.floor(rand() * 256), Math.floor(rand() * 256)));
    ctx.save();
    ctx.globalAlpha = 0.08 * grain;
    ctx.globalCompositeOperation = "overlay";
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (vignette) {
    const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.hypot(W, H) * 0.62);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,0.55)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }
  if (outro < 1) {
    ctx.fillStyle = `rgba(0,0,0,${1 - outro})`;
    ctx.fillRect(0, 0, W, H);
  }
}


/** The music as four smooth drives, 0..1: low end, middle, top, and a hit that decays after each beat. */
export interface Drive { bass: number; mids: number; highs: number; hit: number }

export function drive(frame: Frame): Drive {
  const m = frame.features.mood;
  const f = frame.features;
  return {
    bass: clamp(m[0] * 0.65 + m[1] * 0.45),
    mids: clamp((m[2] + m[3]) * 0.6),
    highs: clamp((m[4] + m[5]) * 0.6),
    hit: Number.isFinite(f.sinceBeat) ? Math.exp(-f.sinceBeat / 0.35) : 0,
  };
}

/** Music time for motion: the song's own clock (faster when loud), or the plain loop clock in a loop. */
export function musicTime(frame: Frame, clock: Clock): number {
  return frame.preset.loop ? clock.t : frame.features.flow;
}

/** Like clockFor, but in a song it runs on music time, so ambient motion quickens with the music. */
export function musicClock(frame: Frame): Clock {
  if (frame.preset.loop) return clockFor(frame);
  return { t: frame.features.flow, speed: (w) => w };
}

/** How large the frame is actually being drawn (1 for export, less in a small preview), for sizing internal work. */
export function drawScale(ctx: CanvasRenderingContext2D): number {
  const m = ctx.getTransform();
  return Math.max(0.25, Math.min(1, Math.hypot(m.a, m.b)));
}

/** A kick drum heard a moment ago: how long ago, and how hard it hit. */
export interface RecentKick { age: number; strength: number }

/**
 * The kicks within the last window seconds, newest first. In a loop, kicks wrap round the
 * loop, so the motion they start carries over the seam.
 */
export function recentKicks(frame: Frame, window: number): RecentKick[] {
  const kicks = frame.track.kicks;
  const out: RecentKick[] = [];
  if (frame.preset.loop) {
    const { start, end } = frame.range, d = frame.duration;
    for (const k of kicks) {
      if (k.time < start || k.time >= end) continue;
      const age = (((frame.local - (k.time - start)) % d) + d) % d;
      if (age < window) out.push({ age, strength: k.strength });
    }
    return out.sort((a, b) => a.age - b.age);
  }
  for (let i = frame.features.kickIndex; i >= 0; i--) {
    const age = frame.t - kicks[i].time;
    if (age >= window) break;
    out.push({ age, strength: kicks[i].strength });
  }
  return out;
}

/** A damped spring's swing after a shove: starts at 0, overshoots, and settles. */
export function spring(age: number, hz: number, settle: number): number {
  return Math.exp(-age / settle) * Math.sin(TAU * hz * age);
}
