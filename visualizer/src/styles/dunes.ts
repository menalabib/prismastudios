import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, LYRIC_FONT, TAU, clamp, drive, musicClock, displayFont, drawFinish, envelope, isBacking, prng, type Clock } from "./common";
import { PRISMA_PALETTE, makeCanvas, mixRGB, paletteOf, rgba, type Palette, sizedOf } from "./palette";

/* ---------- noise ---------- */

/** Smooth 1D value noise, repeatable for any x. */
function noise(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i;
  const h = (n: number) => {
    const s = Math.sin((n + seed * 101.3) * 127.1) * 43758.5453;
    return s - Math.floor(s);
  };
  const u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}

function fbm(x: number, seed: number): number {
  return noise(x, seed) * 0.6 + noise(x * 2.1, seed + 7) * 0.28 + noise(x * 4.3, seed + 13) * 0.12;
}

/* ---------- layout ---------- */

interface Layout {
  horizon: number;
  card: Rect | null;
  sun: { x: number; y: number; r: number };
  lyrics: { x: number; y: number; width: number; align: "center" | "left" };
  title: { x: number; y: number; align: "center" | "left" };
  scale: number;
}

function layout(frame: Frame, hasCover: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const horizon = Math.round(H * 0.66);
    const size = Math.round(H * 0.5);
    const card = hasCover ? { x: Math.round(W * 0.11), y: Math.round(horizon - size - H * 0.06), w: size, h: size } : null;
    const x = card ? card.x + card.w + Math.round(W * 0.07) : W / 2;
    return {
      horizon, card,
      sun: { x: card ? card.x + card.w / 2 : W / 2, y: horizon - H * 0.03, r: H * 0.085 },
      lyrics: { x, y: Math.round(H * 0.42), width: card ? s.x + s.w - x : W * 0.7, align: card ? "left" : "center" },
      title: { x, y: card ? card.y + Math.round(36 * scale) : Math.round(H * 0.18), align: card ? "left" : "center" },
      scale,
    };
  }
  const scale = W / 1080;
  const horizon = Math.round(H * 0.6);
  const size = Math.round(W * (frame.hasLyrics ? 0.54 : 0.64));
  const card = hasCover ? { x: Math.round((W - size) / 2), y: s.y + Math.round(40 * scale), w: size, h: size } : null;
  return {
    horizon, card,
    sun: { x: W / 2, y: horizon - W * 0.03, r: W * 0.1 },
    lyrics: { x: W / 2, y: Math.round(horizon + (s.y + s.h - horizon) * 0.55), width: W * 0.84, align: "center" },
    title: { x: W / 2, y: Math.round(s.y - 40 * scale), align: "center" },
    scale,
  };
}

/* ---------- sky and dunes ---------- */

function drawSky(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  const top = mixRGB(pal.deep, [18, 20, 48], 0.45);
  const low = mixRGB(pal.light, [255, 170, 110], 0.35);
  const g = ctx.createLinearGradient(0, 0, 0, L.horizon);
  g.addColorStop(0, rgba(top, 1));
  g.addColorStop(0.65, rgba(mixRGB(top, low, 0.55), 1));
  g.addColorStop(1, rgba(low, 1));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // The sun sits low and glows brighter as the song builds.
  const { x, y, r } = L.sun;
  const halo = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * (5 + 1.2 * f.energy));
  halo.addColorStop(0, rgba(mixRGB(low, [255, 240, 210], 0.5), (0.5 + 0.3 * f.energy) * glow * env));
  halo.addColorStop(1, rgba(low, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, W, L.horizon + r);
  const disc = ctx.createRadialGradient(x, y - r * 0.2, 0, x, y, r);
  disc.addColorStop(0, rgba(mixRGB(low, [255, 248, 230], 0.75), 0.95 * env));
  disc.addColorStop(1, rgba(mixRGB(low, [255, 170, 90], 0.3), 0.9 * env));
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
}

interface Dune { depth: number; height: number; freq: number; seed: number; drift: number }

const DUNES: Dune[] = [
  { depth: 0.2, height: 0.05, freq: 1.4, seed: 3, drift: 1 / 260 },
  { depth: 0.45, height: 0.08, freq: 1.1, seed: 11, drift: 1 / 170 },
  { depth: 0.75, height: 0.11, freq: 0.85, seed: 23, drift: 1 / 110 },
  { depth: 1, height: 0.13, freq: 0.7, seed: 41, drift: 1 / 75 },
];

/** Height of a dune layer at x (0..1 across the frame), above its base line. */
function duneHeight(d: Dune, x: number, shift: number, music: Float32Array | null): number {
  let h = fbm(x * d.freq * 3 + shift + d.seed, d.seed);
  if (music) {
    // The front ridge leans gently on the spectrum, mirrored from the middle.
    const m = Math.abs(x - 0.5) * 2;
    h += 0.6 * music[Math.min(music.length - 1, Math.floor(m * music.length * 0.8))];
  }
  return h;
}

function smoothSpectrum(spec: Float32Array): Float32Array {
  const out = new Float32Array(spec.length);
  for (let i = 0; i < spec.length; i++) {
    let sum = 0, n = 0;
    for (let k = -3; k <= 3; k++) {
      const j = i + k;
      if (j >= 0 && j < spec.length) { sum += spec[j]; n++; }
    }
    out[i] = sum / n;
  }
  return out;
}

function drawDunes(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, clock: Clock, env: number): { ridge: (x: number) => number } {
  const { width: W, height: H, features: f } = frame;
  const shape = Number(frame.params.shape ?? 0.5);
  const music = shape > 0 ? smoothSpectrum(f.echo).map((v) => v * shape) : null;
  const sand = mixRGB(pal.accents[0], [196, 140, 86], 0.5);
  const shadow = mixRGB(pal.deep, [40, 22, 18], 0.5);
  const rim = mixRGB(pal.light, [255, 214, 160], 0.4);
  const steps = 96;
  let front: number[] = [];
  DUNES.forEach((d, li) => {
    const base = L.horizon + (H - L.horizon) * (0.03 + 0.72 * d.depth ** 1.3);
    const shift = clock.t * clock.speed((TAU * d.drift) / 1) / TAU * 6;
    const pts: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      pts.push(base - H * d.height * duneHeight(d, x, shift, li === DUNES.length - 1 ? music : null));
    }
    // Far dunes are pale with haze; near ones darker, with a lit ridge.
    const tone = mixRGB(mixRGB(sand, rim, 0.35 * (1 - d.depth)), shadow, d.depth * 0.75);
    const g = ctx.createLinearGradient(0, base - H * d.height, 0, H);
    g.addColorStop(0, rgba(tone, 1));
    g.addColorStop(1, rgba(mixRGB(tone, shadow, 0.6), 1));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, H);
    pts.forEach((y, i) => {
      const x = (i / steps) * W;
      if (i === 0) ctx.lineTo(x, y);
      else {
        const px = ((i - 0.5) / steps) * W;
        ctx.quadraticCurveTo(px, (pts[i - 1] + y) / 2 + (y - pts[i - 1]) * 0.0, x, y);
      }
    });
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fill();
    // The sunlit face just under the ridge.
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = rgba(rim, 0.12 * env * (0.6 + 0.4 * f.energy));
    ctx.lineWidth = H * 0.03 * d.depth;
    ctx.beginPath();
    pts.forEach((y, i) => (i === 0 ? ctx.moveTo(0, y + H * 0.012 * d.depth) : ctx.lineTo((i / steps) * W, y + H * 0.012 * d.depth)));
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = rgba(rim, (0.25 + 0.35 * d.depth) * env * (0.7 + 0.3 * f.energy));
    ctx.lineWidth = (1 + 2 * d.depth) * (W / 1080);
    ctx.beginPath();
    pts.forEach((y, i) => (i === 0 ? ctx.moveTo(0, y) : ctx.lineTo((i / steps) * W, y)));
    ctx.stroke();
    front = pts;
  });
  return { ridge: (x: number) => front[Math.max(0, Math.min(steps, Math.round(x * steps)))] };
}

/* ---------- blowing sand ---------- */

interface Grain { x: number; y: number; speed: number; size: number; lift: number; phase: number }

const GRAINS: Grain[] = (() => {
  const rand = prng(1201);
  return Array.from({ length: 260 }, () => ({ x: rand(), y: rand(), speed: 0.05 + rand() * 0.12, size: 0.6 + rand() * 1.6, lift: rand(), phase: rand() * TAU }));
})();

function drawWind(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, ridge: (x: number) => number, env: number): void {
  const amount = Number(frame.params.wind ?? 0.6);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  const rim = mixRGB(pal.light, [255, 222, 180], 0.5);
  const gust = f.pulse * 0.02;
  const density = 0.2 + 0.5 * f.energy + 0.5 * drive(frame).highs;
  for (const g of GRAINS) {
    if (g.lift > density) continue;
    const run = clock.speed(TAU * g.speed) / TAU;
    const x = (((g.x + clock.t * run + gust * g.speed * 10) % 1) + 1) % 1;
    // Grains skim the front ridge, some lifted higher by the wind.
    const ground = ridge(x);
    const y = ground - (0.004 + g.lift * g.lift * 0.08) * H + Math.sin(clock.t * clock.speed(3) + g.phase) * H * 0.004;
    const a = (0.45 + 0.5 * (f.mood[4] + f.mood[5]) / 2) * amount * env * (1 - g.lift * 0.4);
    ctx.fillStyle = rgba(rim, a);
    const s = g.size * (W / 1080);
    ctx.fillRect(x * W, y, s * 2.4, s);
  }
}

/* ---------- the cover as a mirage ---------- */

function drawCard(ctx: CanvasRenderingContext2D, frame: Frame, card: Rect, pal: Palette, clock: Clock, env: { intro: number; outro: number }): void {
  const motion = Number(frame.params.motion ?? 0.5);
  const cover = sizedOf(frame.cover!, card.w * 1.5);
  const iw = (cover as { width: number }).width, ih = (cover as { height: number }).height;
  const y = card.y + (1 - env.intro) * card.h * 0.05;
  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = card.w * 0.1;
  ctx.shadowOffsetY = card.h * 0.04;
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.fillRect(card.x, y, card.w, card.h);
  ctx.shadowColor = "transparent";
  ctx.beginPath();
  ctx.rect(card.x, y, card.w, card.h);
  ctx.clip();
  // Heat haze: thin bands of the art drifting side to side, strongest near the bottom.
  const strips = 32;
  for (let i = 0; i < strips; i++) {
    const v0 = i / strips, v1 = (i + 1) / strips;
    const amp = card.w * 0.006 * motion * (0.3 + v0);
    const shift = amp * Math.sin(v0 * TAU * 3.1 - clock.t * clock.speed(2.6)) + amp * 0.6 * Math.sin(v0 * TAU * 7.7 + clock.t * clock.speed(3.9));
    ctx.drawImage(cover, 0, v0 * ih, iw, (v1 - v0) * ih + 1, card.x + shift, y + v0 * card.h, card.w, (v1 - v0) * card.h + 1);
  }
  // Warm late light across it.
  const warm = ctx.createLinearGradient(card.x + card.w, y, card.x, y + card.h);
  warm.addColorStop(0, rgba(mixRGB(pal.light, [255, 200, 140], 0.5), 0.22));
  warm.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalCompositeOperation = "soft-light";
  ctx.fillStyle = warm;
  ctx.fillRect(card.x, y, card.w, card.h);
  ctx.restore();
}

/* ---------- lyrics from sand ---------- */

interface Dot { x: number; y: number; word: number }
interface Sampled { dots: Dot[]; words: { x: number; w: number; row: number; start: number; end: number }[]; rows: number; lineH: number; px: number; text: string; rtl: boolean }

const sampled = new Map<string, Sampled>();

function lyricFont(text: string, size: number): string {
  return ARABIC.test(text) ? `700 ${size}px "${ARABIC_FONT}", ${LYRIC_FONT}` : `700 ${size}px ${LYRIC_FONT}`;
}

/** The grains that make up a line of text: positions sampled from the rendered words, relative to the line's anchor. */
function sampleLine(ctx: CanvasRenderingContext2D, text: string, px: number, width: number, align: "center" | "left"): Sampled {
  const key = `${text}|${px}|${Math.round(width)}|${align}`;
  const hit = sampled.get(key);
  if (hit) return hit;
  const rtl = ARABIC.test(text);
  ctx.save();
  ctx.font = lyricFont(text, px);
  const space = ctx.measureText(" ").width;
  const parts = text.split(/\s+/).filter(Boolean);
  const lineH = px * (rtl ? 1.5 : 1.2);
  // Lay the words out in rows.
  const rows: { words: { t: string; w: number; i: number }[]; width: number }[] = [];
  let row = { words: [] as { t: string; w: number; i: number }[], width: 0 };
  parts.forEach((t, i) => {
    const w = ctx.measureText(t).width;
    if (row.words.length && row.width + space + w > width) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + w;
    row.words.push({ t, w, i });
  });
  if (row.words.length) rows.push(row);
  ctx.restore();
  const cw = Math.ceil(width + px), ch = Math.ceil(rows.length * lineH + px);
  const c = makeCanvas(cw, ch);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.font = lyricFont(text, px);
  g.textBaseline = "alphabetic";
  const words: Sampled["words"] = [];
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  let at = 0;
  const wordBoxes: { x0: number; x1: number; y0: number; y1: number; i: number; row: number }[] = [];
  rows.forEach((r, ri) => {
    let x = align === "center" ? (cw - r.width) / 2 : px / 2;
    const ordered = rtl ? [...r.words].reverse() : r.words;
    for (const w of ordered) {
      g.fillStyle = "#fff";
      g.fillText(w.t, x, px + ri * lineH);
      wordBoxes.push({ x0: x, x1: x + w.w, y0: ri * lineH, y1: (ri + 1) * lineH + px * 0.3, i: w.i, row: ri });
      x += w.w + space;
    }
  });
  parts.forEach((p, i) => {
    const d = (p.length + 1.5) / total;
    const box = wordBoxes.find((b) => b.i === i)!;
    words.push({ x: box.x0, w: box.x1 - box.x0, row: box.row, start: at, end: at + d });
    at += d;
  });
  const data = g.getImageData(0, 0, cw, ch).data;
  const step = Math.max(2, Math.round(px / 22));
  const dots: Dot[] = [];
  for (let y = 0; y < ch; y += step) {
    for (let x = 0; x < cw; x += step) {
      if (data[(y * cw + x) * 4 + 3] > 128) {
        const box = wordBoxes.find((b) => x >= b.x0 - 2 && x <= b.x1 + 2 && y >= b.y0 && y <= b.y1);
        dots.push({ x: x - (align === "center" ? cw / 2 : px / 2), y: y - px, word: box ? box.i : 0 });
      }
    }
  }
  const out: Sampled = { dots, words, rows: rows.length, lineH, px, text, rtl };
  sampled.set(key, out);
  if (sampled.size > 80) sampled.delete(sampled.keys().next().value!);
  return out;
}

function drawSandLine(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, text: string, start: number, end: number,
  form: number, scatter: number, alpha: number,
): void {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round((frame.width > frame.height ? 62 : 68) * L.scale * (backing ? 0.75 : 1));
  const s = sampleLine(ctx, shown, px, L.lyrics.width, L.lyrics.align);
  const { width: W } = frame;
  const sand = mixRGB(pal.light, [255, 226, 184], 0.55);
  const rand = prng(shown.length * 977 + px);
  const ox = L.lyrics.x, oy = L.lyrics.y;
  const sungSpan = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const sungAt = (frame.t - start) / sungSpan;
  // Once the grains have gathered, the line is drawn as text so it reads cleanly.
  const settled = clamp((form - 0.75) / 0.25) * (1 - clamp(scatter * 3));
  ctx.save();
  const size = Math.max(1.2, px / 26);
  for (const d of s.dots) {
    const delay = rand() * 0.45;
    const fx = clamp((form - delay) / (1 - delay));
    const sx = clamp((scatter - rand() * 0.4) / 0.6);
    // Grains arrive from upwind (the left) and leave downwind, lifting as they go.
    const fromX = -W * (0.15 + rand() * 0.5), fromY = (rand() - 0.5) * px * 3;
    const toX = W * (0.2 + rand() * 0.7), toY = -px * (0.5 + rand() * 2);
    const e = ease(fx);
    let x = ox + d.x + fromX * (1 - e), y = oy + d.y + fromY * (1 - e);
    x += toX * sx * sx;
    y += toY * sx;
    const a = alpha * (fx > 0 ? 0.35 + 0.65 * e : 0) * (1 - sx) * (1 - settled * 0.75);
    if (a < 0.02) continue;
    ctx.fillStyle = rgba(sand, a);
    ctx.fillRect(x, y, size, size);
  }
  if (settled > 0.01) {
    ctx.font = lyricFont(shown, px);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    const base = L.lyrics.align === "center" ? ox - (Math.ceil(L.lyrics.width + px)) / 2 : ox - px / 2;
    s.words.forEach((w, i) => {
      const lit = ease(clamp((sungAt - w.start) / Math.max(0.05, w.end - w.start)));
      const word = shown.split(/\s+/).filter(Boolean)[i];
      ctx.globalAlpha = alpha * settled * (0.62 + 0.38 * lit) * (backing ? 0.8 : 1);
      ctx.fillStyle = rgba(mixRGB(sand, [255, 255, 255], 0.4 * lit), 1);
      ctx.shadowColor = rgba(mixRGB(pal.light, [255, 180, 100], 0.4), 0.7 * lit);
      ctx.shadowBlur = 20 * L.scale * lit;
      ctx.fillText(word, base + w.x, oy + w.row * s.lineH);
    });
  }
  ctx.restore();
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const since = frame.t - lyric.start;
  if (lyric.prev && since < 1.2) drawSandLine(ctx, frame, L, pal, lyric.prev, lyric.start - 5, lyric.start, 1, clamp(since / 1.1), alpha);
  const holdEnd = lyric.end - lyric.start;
  const fading = clamp((since - holdEnd) / 0.8);
  drawSandLine(ctx, frame, L, pal, lyric.text, lyric.start, lyric.end, clamp(since / 0.9), lyric.prev && since < 0.5 ? 0 : fading, alpha);
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const size = Math.round(30 * L.scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.9;
  ctx.textAlign = L.title.align;
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 240, 220], 0.6), 1);
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 12 * L.scale;
  ctx.letterSpacing = `${Math.round(size * 0.3)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), L.title.x, L.title.y);
  ctx.restore();
}

export const dunes: Style = {
  id: "dunes",
  name: "Dunes",
  description: "A desert at dusk in your art's colours: drifting dunes shaped by the music, wind-blown sand, and lyrics that gather from the sand and scatter on the wind.",
  usesArt: true,
  params: [
    { key: "glow", label: "Sun", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "wind", label: "Wind & sand", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "shape", label: "Music in the dunes", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "motion", label: "Heat haze", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.45 },
    { key: "prismaColours", label: "Prisma colours instead of the cover's", kind: "toggle", default: false },
    { key: "showCover", label: "Show cover", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const hasCover = !!frame.cover && frame.params.showCover !== false;
    const showText = frame.preset.text && frame.params.showText !== false;
    const pal = hasCover && frame.params.prismaColours !== true ? paletteOf(frame.cover!) : PRISMA_PALETTE;
    const L = layout(frame, hasCover);
    const env = envelope(frame);
    const clock = musicClock(frame);
    ctx.save();
    drawSky(ctx, frame, L, pal, env.intro);
    if (L.card) drawCard(ctx, frame, L.card, pal, clock, env);
    const { ridge } = drawDunes(ctx, frame, L, pal, clock, env.intro);
    drawWind(ctx, frame, pal, clock, ridge, env.intro);
    if (showText) drawTitle(ctx, frame, L, pal, env.text);
    drawLyrics(ctx, frame, L, pal, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};

