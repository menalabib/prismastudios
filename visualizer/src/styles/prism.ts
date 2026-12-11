import { ARABIC_FONT, DISPLAY_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { PRISMA_PALETTE, blurredOf, makeCanvas, mixRGB, paletteOf, rgba, type Palette } from "./palette";

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const LYRIC_FONT = `"Avenir Next", "Helvetica Neue", system-ui, sans-serif`;
const TAU = Math.PI * 2;

function clamp(x: number, lo = 0, hi = 1): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Mulberry32: small seeded PRNG so bokeh and grain repeat exactly. */
function prng(seed: number): () => number {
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
interface Clock { t: number; speed(radPerSec: number): number }

function clockFor(frame: Frame): Clock {
  if (!frame.preset.loop) return { t: frame.t, speed: (w) => w };
  const d = frame.duration;
  return { t: frame.local, speed: (w) => (Math.round((w * d) / TAU) * TAU) / d };
}

function wave(clock: Clock, periodSeconds: number, phase = 0): number {
  return Math.sin(clock.t * clock.speed(TAU / periodSeconds) + phase);
}

/** Intro rise, outro fade, and when text appears; all 1 in a loop. */
function envelope(frame: Frame): { intro: number; outro: number; text: number } {
  if (!frame.preset.intro) return { intro: 1, outro: 1, text: 1 };
  return {
    intro: ease(clamp(frame.local / 2)),
    outro: 1 - ease(clamp((frame.local - (frame.duration - 2)) / 2)),
    text: ease(clamp((frame.local - 0.8) / 1.4)),
  };
}

/* ---------- layout ---------- */

interface Layout {
  card: Rect | null;
  text: { x: number; y: number; width: number; align: "center" | "left" };
  lyrics: { x: number; y: number; width: number; height: number; align: "center" | "left" };
  ribbon: { base: number; height: number };
  scale: number;
}

function layout(frame: Frame, hasCover: boolean, showText: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const size = Math.round(H * 0.6);
    const card = hasCover ? { x: Math.round(W * 0.085), y: Math.round((H - size) / 2 - H * 0.04), w: size, h: size } : null;
    const colX = card ? card.x + card.w + Math.round(W * 0.06) : Math.round(W * 0.14);
    const colW = s.x + s.w - colX;
    const align = card ? "left" : "center";
    const x = align === "center" ? W / 2 : colX;
    return {
      card,
      text: { x, y: card ? card.y + Math.round(36 * scale) : Math.round(H * 0.2), width: card ? colW : W * 0.7, align },
      lyrics: { x, y: Math.round(H * 0.47), width: card ? colW : W * 0.7, height: H * 0.4, align },
      ribbon: { base: Math.round(H * 0.93), height: Math.round(H * 0.15) },
      scale,
    };
  }
  const scale = W / 1080;
  const lyricsH = frame.hasLyrics ? Math.round(430 * scale) : 0;
  const textH = showText ? Math.round(120 * scale) : 0;
  const room = s.h - lyricsH - textH;
  const size = Math.round(Math.min(W * (frame.hasLyrics ? 0.66 : 0.8), room - 30 * scale));
  const cardY = s.y + (frame.hasLyrics ? 0 : Math.round(Math.max(0, room - size) * 0.35));
  const card = hasCover ? { x: Math.round((W - size) / 2), y: cardY, w: size, h: size } : null;
  const below = card ? card.y + card.h : s.y + Math.round(s.h * 0.28);
  return {
    card,
    text: { x: W / 2, y: below + Math.round(64 * scale), width: s.w, align: "center" },
    lyrics: { x: W / 2, y: below + textH + Math.round(150 * scale), width: W * 0.84, height: lyricsH, align: "center" },
    ribbon: { base: Math.round(H * 0.835), height: Math.round(H * 0.11) },
    scale,
  };
}

/* ---------- ambient field ---------- */

function drawField(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  const motion = Number(frame.params.motion ?? 0.6);
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.fillRect(0, 0, W, H);
  const cover = frame.cover && frame.params.showCover !== false ? frame.cover : null;
  if (cover) {
    // Two copies of the blurred art turning slowly against each other: a living colour field.
    const art = blurredOf(cover) as CanvasImageSource;
    const big = Math.max(W, H) * 1.5;
    const layers: [number, number, number, number, number][] = [
      // scale, rotation period, drift period, alpha, phase
      [1.0, 70, 23, 1, 0],
      [1.35, -95, 31, 0.7, 2.1],
    ];
    layers.forEach(([k, rotPeriod, driftPeriod, alpha, phase], i) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (i > 0) ctx.globalCompositeOperation = "soft-light";
      ctx.translate(W / 2 + W * 0.06 * motion * wave(clock, driftPeriod, phase), H / 2 + H * 0.04 * motion * wave(clock, driftPeriod * 1.3, phase + 1));
      ctx.rotate(clock.t * clock.speed(TAU / rotPeriod) * (0.4 + motion));
      if (i > 0) ctx.scale(-1, 1);
      const s = big * k;
      ctx.drawImage(art, -s / 2, -s / 2, s, s);
      ctx.restore();
    });
  } else {
    // No cover: soft blobs in the palette.
    pal.accents.slice(0, 4).forEach((c, i) => {
      const x = W * (0.5 + 0.35 * wave(clock, 29 + i * 7, i * 1.7));
      const y = H * (0.45 + 0.3 * wave(clock, 37 + i * 5, i * 2.3 + 1));
      const r = Math.max(W, H) * 0.55;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(c, 0.32));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    });
  }
  // Deepen the colour, then let choruses lift the light while verses sit darker.
  ctx.save();
  ctx.globalCompositeOperation = "saturation";
  ctx.fillStyle = rgba(pal.accents[0], 0.45);
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  const dim = clamp(0.62 - 0.24 * f.energy * glow - 0.08 * f.mood[0] * glow, 0.2, 0.8);
  ctx.fillStyle = `rgba(0,0,0,${dim + (1 - env) * (1 - dim)})`;
  ctx.fillRect(0, 0, W, H);
}

/* ---------- bokeh ---------- */

interface Orb { x: number; y: number; z: number; r: number; colour: number; band: number; speed: number; sway: number; phase: number }

const ORBS: Orb[] = (() => {
  const rand = prng(77);
  return Array.from({ length: 38 }, () => {
    const z = 0.25 + rand() * 0.75; // depth: 1 is near
    const r = (0.008 + rand() * rand() * 0.06) * (0.5 + z);
    return {
      x: rand(), y: rand(), z, r, colour: Math.floor(rand() * 4),
      // Big orbs answer the low end, small ones the highs.
      band: Math.min(5, Math.floor((1 - clamp(r / 0.07)) * 6)),
      speed: 0.004 + rand() * 0.012, sway: 0.01 + rand() * 0.03, phase: rand() * TAU,
    };
  }).sort((a, b) => a.z - b.z);
})();

function drawBokeh(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const amount = Number(frame.params.bokeh ?? 0.7);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  const unit = Math.max(W, H);
  const flare = Number.isFinite(f.sinceBeat) ? Math.exp(-f.sinceBeat / 0.45) : 0;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const o of ORBS) {
    const rise = clock.speed(TAU * o.speed * o.z) / TAU;
    const y = (((o.y - clock.t * rise) % 1) + 1) % 1;
    const x = o.x + o.sway * Math.sin(clock.t * clock.speed(0.35 + o.z * 0.3) + o.phase);
    const level = f.mood[o.band] ** 1.4;
    const beat = o.band < 2 ? flare * 0.5 : 0;
    const a = (0.08 + 0.3 * level + 0.18 * beat) * (0.35 + 0.65 * o.z) * amount * env;
    if (a < 0.004) continue;
    const r = o.r * unit * (1 + 0.12 * level);
    const cx = x * W, cy = y * H * 1.1 - H * 0.05;
    const c = mixRGB(pal.accents[o.colour % pal.accents.length], pal.light, 0.35);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    // A lens disc: nearly flat, a touch brighter at the rim, soft edge; far discs are softer.
    const soft = 1 - o.z;
    g.addColorStop(0, rgba(c, a * 0.8));
    g.addColorStop(0.72 - soft * 0.3, rgba(c, a * 0.9));
    g.addColorStop(0.9 - soft * 0.2, rgba(c, a));
    g.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/* ---------- light shafts ---------- */

function drawRays(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const amount = Number(frame.params.rays ?? 0.6);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  const strength = (0.1 + 0.2 * f.energy + 0.08 * f.mood[2]) * amount * env;
  const len = Math.hypot(W, H) * 1.2;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  // Shafts fall from a light above the frame, swaying very slowly.
  const ox = W * (0.62 + 0.06 * wave(clock, 41)), oy = -H * 0.12;
  for (let i = 0; i < 5; i++) {
    const angle = Math.PI / 2 + 0.32 + (i - 2) * 0.16 + 0.025 * wave(clock, 27 + i * 6, i);
    const width = W * (0.05 + 0.04 * ((i * 37) % 5) / 4);
    const a = strength * (0.6 + 0.4 * Math.sin(clock.t * clock.speed(TAU / (19 + i * 4)) + i * 1.3));
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(angle - Math.PI / 2);
    const g = ctx.createLinearGradient(0, 0, 0, len);
    g.addColorStop(0, rgba(pal.light, a));
    g.addColorStop(0.55, rgba(pal.light, a * 0.35));
    g.addColorStop(1, rgba(pal.light, 0));
    ctx.fillStyle = g;
    // Nested shapes, widest faintest, give the shaft a soft edge without a blur.
    for (const [k, alpha] of [[1, 0.35], [0.62, 0.45], [0.3, 0.6]] as const) {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.moveTo(-width * 0.6 * k, 0);
      ctx.lineTo(width * 0.6 * k, 0);
      ctx.lineTo(width * k, len);
      ctx.lineTo(-width * k, len);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();
}

/* ---------- cover card ---------- */

function drawCard(ctx: CanvasRenderingContext2D, frame: Frame, card: Rect, pal: Palette, clock: Clock, env: { intro: number; outro: number }): void {
  const f = frame.features;
  const motion = Number(frame.params.motion ?? 0.6);
  const glow = Number(frame.params.glow ?? 0.7);
  // A print held in the hand: it floats and turns a little, and grows only as the song builds.
  const grow = 1 + 0.025 * f.energy + (1 - env.intro) * -0.05;
  const w = card.w * grow, h = card.h * grow;
  const cx = card.x + card.w / 2 + card.w * 0.012 * motion * wave(clock, 13, 0.4);
  const cy = card.y + card.h / 2 + card.h * 0.014 * motion * wave(clock, 17, 1.9) + (1 - env.intro) * card.h * 0.04;
  const turn = 0.02 * motion * wave(clock, 19, 0.8);
  const radius = card.w * 0.03;

  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  // Halo of the art's own light behind the card, breathing with the low end.
  const halo = ctx.createRadialGradient(cx, cy, w * 0.2, cx, cy, w * 1.05);
  halo.addColorStop(0, rgba(pal.light, (0.18 + 0.3 * f.mood[0] + 0.15 * f.energy) * glow));
  halo.addColorStop(1, rgba(pal.light, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(cx - w * 1.1, cy - h * 1.1, w * 2.2, h * 2.2);

  ctx.translate(cx, cy);
  ctx.transform(1 - Math.abs(turn) * 0.6, turn * 0.5, 0, 1, 0, 0);
  ctx.rotate(0.006 * motion * wave(clock, 23, 2.5));
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = w * 0.09;
  ctx.shadowOffsetY = h * 0.045;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, radius);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  ctx.drawImage(frame.cover!, -w / 2, -h / 2, w, h);

  // A band of light glides across the art at the top of every four bars.
  const sweep = sweepProgress(frame);
  if (sweep >= 0 && sweep <= 1) {
    const p = ease(sweep) * 2.2 - 0.6;
    const band = ctx.createLinearGradient(-w / 2 + p * w - w * 0.35, -h / 2, -w / 2 + p * w + w * 0.15, h / 2);
    band.addColorStop(0, "rgba(255,255,255,0)");
    band.addColorStop(0.5, `rgba(255,255,255,${0.2 * glow * Math.sin(Math.PI * sweep)})`);
    band.addColorStop(1, "rgba(255,255,255,0)");
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = band;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.globalCompositeOperation = "source-over";
  }
  // Glass edge.
  ctx.lineWidth = Math.max(1.5, w * 0.002);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.beginPath();
  ctx.roundRect(-w / 2 + 1, -h / 2 + 1, w - 2, h - 2, radius);
  ctx.stroke();
  ctx.restore();
}

/** 0..1 while a light sweep runs, otherwise -1. */
function sweepProgress(frame: Frame): number {
  const duration = 1.8;
  if (frame.preset.loop) return (frame.local - frame.duration * 0.2) / duration;
  const f = frame.features;
  if (f.beatIndex >= 0) return f.beatIndex % 16 === 0 ? f.sinceBeat / duration : -1;
  return (frame.t % 12) / duration;
}

/* ---------- spectrum ribbon ---------- */

function sideValues(spectrum: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count);
  const n = spectrum.length;
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i / count) * n), b = Math.max(a + 1, Math.floor(((i + 1) / count) * n));
    let v = 0;
    for (let k = a; k < b; k++) v = Math.max(v, spectrum[Math.min(k, n - 1)]);
    out[i] = v;
  }
  // Light spatial smoothing so the ribbon reads as one surface.
  const s = new Float32Array(count);
  for (let i = 0; i < count; i++) s[i] = (out[Math.max(0, i - 1)] + 2 * out[i] + out[Math.min(count - 1, i + 1)]) / 4;
  return s;
}

function ribbonPoints(values: Float32Array, W: number, base: number, height: number): [number, number][] {
  const n = values.length;
  const pts: [number, number][] = [];
  // Mirrored: bass in the middle, treble toward the edges, tapering into the floor like a ridge.
  for (let i = -n + 1; i < n; i++) {
    const u = i / (n - 1);
    const taper = Math.cos(u * Math.PI / 2) ** 0.8;
    const v = 0.08 + 0.92 * values[Math.abs(i)];
    pts.push([W / 2 + u * (W / 2) * 1.02, base - v * height * taper]);
  }
  return pts;
}

function tracePath(ctx: CanvasRenderingContext2D, pts: [number, number][]): void {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

function drawRibbon(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, env: number): void {
  if (frame.params.ribbon === false) return;
  const { width: W, features: f } = frame;
  const amount = Number(frame.params.ribbonHeight ?? 0.6);
  const height = L.ribbon.height * (0.45 + amount) * (0.75 + 0.35 * f.energy) * env;
  const base = L.ribbon.base;
  const n = 40;
  // The lowest octave is mostly sustained sub; leaving it out keeps the middle alive.
  const shape = (spec: Float32Array) => sideValues(spec.subarray(Math.round(spec.length * 0.1)), n).map((v) => v ** 1.5);
  const now = ribbonPoints(shape(f.spectrum), W, base, height);
  const trail = ribbonPoints(shape(f.echo), W, base, height * 0.92);
  const across = ctx.createLinearGradient(0, 0, W, 0);
  const cols = pal.accents.length > 1 ? pal.accents : [pal.accents[0], pal.light];
  const stops = [...cols.slice().reverse(), ...cols.slice(1)];
  stops.forEach((c, i) => across.addColorStop(i / (stops.length - 1), rgba(mixRGB(c, pal.light, 0.25), 1)));

  ctx.save();
  // Body: the colour under the line, fading toward the base.
  ctx.beginPath();
  tracePath(ctx, now);
  ctx.lineTo(W, base);
  ctx.lineTo(0, base);
  ctx.closePath();
  const body = ctx.createLinearGradient(0, base - height, 0, base);
  body.addColorStop(0, rgba(pal.light, 0.34 * env));
  body.addColorStop(1, rgba(pal.light, 0.08 * env));
  ctx.fillStyle = body;
  ctx.globalCompositeOperation = "screen";
  ctx.fill();
  // Its reflection below the base.
  ctx.save();
  ctx.translate(0, base * 2);
  ctx.scale(1, -1);
  ctx.beginPath();
  tracePath(ctx, now);
  ctx.lineTo(W, base);
  ctx.lineTo(0, base);
  ctx.closePath();
  const refl = ctx.createLinearGradient(0, base - height * 0.6, 0, base);
  refl.addColorStop(0, rgba(pal.light, 0));
  refl.addColorStop(1, rgba(pal.light, 0.08 * env));
  ctx.fillStyle = refl;
  ctx.fill();
  ctx.restore();
  ctx.globalCompositeOperation = "source-over";
  // The trail, then the bright edge with its glow.
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  tracePath(ctx, trail);
  ctx.strokeStyle = across;
  ctx.globalAlpha = 0.28 * env;
  ctx.lineWidth = 2 * L.scale;
  ctx.stroke();
  ctx.beginPath();
  tracePath(ctx, now);
  ctx.globalAlpha = 0.95 * env;
  ctx.lineWidth = 3.2 * L.scale;
  ctx.shadowColor = rgba(pal.light, 0.8);
  ctx.shadowBlur = 22 * L.scale;
  ctx.stroke();
  ctx.restore();
}

/* ---------- text ---------- */

function displayFont(text: string, weight: number, size: number): string {
  return ARABIC.test(text)
    ? `${weight} ${size}px "${ARABIC_FONT}", "${DISPLAY_FONT}", sans-serif`
    : `${weight} ${size}px "${DISPLAY_FONT}", "${ARABIC_FONT}", sans-serif`;
}

function lyricFont(text: string, weight: number, size: number, brand: boolean): string {
  if (ARABIC.test(text)) return `${weight} ${size}px "${ARABIC_FONT}", ${LYRIC_FONT}`;
  return brand ? displayFont(text, weight, size) : `${weight} ${size}px ${LYRIC_FONT}`;
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const { x, y, align } = L.text;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 14 * L.scale;
  ctx.fillStyle = "#fff";
  const size = Math.round((frame.width > frame.height ? 40 : 38) * L.scale);
  ctx.letterSpacing = `${Math.round(size * 0.22)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  if (frame.title) ctx.fillText(frame.title.toUpperCase(), x, y);
  if (frame.artist) {
    const small = Math.round(size * 0.5);
    ctx.letterSpacing = `${Math.round(small * 0.4)}px`;
    ctx.font = displayFont(frame.artist, 400, small);
    ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.6), 0.85);
    ctx.fillText(frame.artist.toUpperCase(), x, y + size * 0.62 + small);
  }
  ctx.restore();
}

interface Word { text: string; width: number; start: number; end: number }
interface LaidLine { words: Word[]; width: number }

/** Splits a line into wrapped rows of words, each word timed by its share of the letters. */
function layoutWords(ctx: CanvasRenderingContext2D, text: string, start: number, sung: number, width: number): LaidLine[] {
  const parts = text.split(/\s+/).filter(Boolean);
  const weights = parts.map((p) => p.length + 1.5);
  const total = weights.reduce((a, b) => a + b, 0);
  const space = ctx.measureText(" ").width;
  let at = start;
  const words = parts.map((p, i) => {
    const d = (weights[i] / total) * sung;
    const w: Word = { text: p, width: ctx.measureText(p).width, start: at, end: at + d };
    at += d;
    return w;
  });
  const lines: LaidLine[] = [];
  let current: LaidLine = { words: [], width: 0 };
  for (const w of words) {
    const add = (current.words.length ? space : 0) + w.width;
    if (current.words.length && current.width + add > width) {
      lines.push(current);
      current = { words: [], width: 0 };
    }
    current.width += (current.words.length ? space : 0) + w.width;
    current.words.push(w);
  }
  if (current.words.length) lines.push(current);
  return lines;
}

/** A line wrapped in parentheses is a backing vocal. */
function isBacking(text: string): boolean {
  return /^\(.*\)$/.test(text.trim());
}

function drawLyricBlock(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, text: string, start: number, end: number,
  y: number, size: number, alpha: number, karaoke: boolean,
): number {
  const brand = frame.params.brandLyrics === true;
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.72 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = lyricFont(shown, backing ? 500 : 700, px, brand);
  ctx.letterSpacing = brand ? `${Math.round(px * 0.04)}px` : "0px";
  const label = brand && !rtl ? shown.toUpperCase() : shown;
  // Sing through most of the line, leaving its tail for the held note.
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, label.length * 0.09 + 0.8));
  const rows = layoutWords(ctx, label, start, sung, L.lyrics.width);
  const lineH = px * (rtl ? 1.5 : 1.18);
  const space = ctx.measureText(" ").width;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.direction = "ltr";
  rows.forEach((row, r) => {
    const rowY = y + r * lineH;
    let x = L.lyrics.align === "center" ? L.lyrics.x - row.width / 2 : L.lyrics.x;
    const ordered = rtl ? [...row.words].reverse() : row.words;
    for (const w of ordered) {
      const lit = karaoke ? clamp((frame.t - w.start) / Math.max(0.12, w.end - w.start)) : 0;
      const on = ease(lit);
      const base = backing ? 0.42 : 0.34;
      ctx.globalAlpha = alpha * (base + (1 - base) * on) * (backing ? 0.85 : 1);
      ctx.fillStyle = "#fff";
      if (on > 0 && on < 1 && !backing) {
        ctx.shadowColor = rgba(pal.light, 0.9 * Math.sin(Math.PI * on));
        ctx.shadowBlur = 26 * L.scale;
      } else {
        ctx.shadowColor = "rgba(0,0,0,0.3)";
        ctx.shadowBlur = 12 * L.scale;
      }
      ctx.fillText(w.text, x, rowY - 3 * L.scale * on);
      x += w.width + space;
    }
  });
  return rows.length * lineH;
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 68 : 74) * L.scale;
  const since = frame.t - lyric.start;
  const enter = ease(clamp(since / 0.45));
  ctx.save();
  // The previous line drifts up and away as the new one arrives.
  if (lyric.prev && since < 0.6) {
    const out = ease(clamp(since / 0.5));
    drawLyricBlock(ctx, frame, L, pal, lyric.prev, lyric.start - 10, lyric.start, L.lyrics.y - size * 1.4 * out, size * (1 - 0.15 * out), alpha * (1 - out) * 0.7, false);
  }
  const rise = (1 - enter) * size * 0.9;
  const used = drawLyricBlock(ctx, frame, L, pal, lyric.text, lyric.start, lyric.end, L.lyrics.y + rise, size, alpha * enter, true);
  if (lyric.next) {
    drawLyricBlock(ctx, frame, L, pal, lyric.next, lyric.end, lyric.end + 1, L.lyrics.y + rise + used + size * 0.35, size * 0.62, alpha * 0.75 * enter, false);
  }
  ctx.restore();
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

function drawFinish(ctx: CanvasRenderingContext2D, frame: Frame, outro: number): void {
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
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.hypot(W, H) * 0.62);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.55)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  if (outro < 1) {
    ctx.fillStyle = `rgba(0,0,0,${1 - outro})`;
    ctx.fillRect(0, 0, W, H);
  }
}

export const prism: Style = {
  id: "prism",
  name: "Prisma Glow",
  description: "Your art becomes the light: a living colour field, bokeh and rays that move with the song, and the cover floating above a glowing spectrum ridge.",
  params: [
    { key: "glow", label: "Glow", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "motion", label: "Motion", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "bokeh", label: "Bokeh", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "rays", label: "Light rays", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "ribbonHeight", label: "Spectrum height", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "ribbon", label: "Spectrum line", kind: "toggle", default: true },
    { key: "prismaColours", label: "Prisma colours instead of the cover's", kind: "toggle", default: false },
    { key: "brandLyrics", label: "Lemon Milk for lyrics", kind: "toggle", default: false },
    { key: "showCover", label: "Show cover", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const hasCover = !!frame.cover && frame.params.showCover !== false;
    const showText = frame.preset.text && frame.params.showText !== false;
    const pal = hasCover && frame.params.prismaColours !== true ? paletteOf(frame.cover!) : PRISMA_PALETTE;
    const L = layout(frame, hasCover, showText);
    const env = envelope(frame);
    const clock = clockFor(frame);
    ctx.save();
    drawField(ctx, frame, pal, clock, env.intro);
    drawRays(ctx, frame, pal, clock, env.intro);
    drawBokeh(ctx, frame, pal, clock, env.intro);
    drawRibbon(ctx, frame, L, pal, env.intro);
    if (L.card) drawCard(ctx, frame, L.card, pal, clock, env);
    if (showText) drawTitle(ctx, frame, L, pal, env.text);
    drawLyrics(ctx, frame, L, pal, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
