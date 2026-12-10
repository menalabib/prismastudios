import { ARABIC_FONT, DISPLAY_FONT, SPECTRUM, ease } from "../brand";
import type { Frame, Rect, Style } from "../types";

type RGB = [number, number, number];

const RGBS: RGB[] = SPECTRUM.map((hex) => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]);

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;

function clamp(x: number, lo = 0, hi = 1): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Spectrum colour at position p in 0..1 (red for bass, green for treble). */
function spectrumAt(p: number): RGB {
  const x = clamp(p) * (RGBS.length - 1);
  const i = Math.min(Math.floor(x), RGBS.length - 2);
  const f = x - i;
  const a = RGBS[i], b = RGBS[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

function rgba(c: RGB, a: number): string {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a)})`;
}

/** Mulberry32: small seeded PRNG so particles and grain repeat exactly. */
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

let grainTile: HTMLCanvasElement | OffscreenCanvas | null = null;

function getGrainTile(): HTMLCanvasElement | OffscreenCanvas {
  if (grainTile) return grainTile;
  const size = 256;
  const tile = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(size, size) : document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const g = tile.getContext("2d") as CanvasRenderingContext2D;
  const img = g.createImageData(size, size);
  const rand = prng(1337);
  for (let i = 0; i < size * size; i++) {
    const v = (rand() * 255) | 0;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainTile = tile;
  return tile;
}

interface Particle { x: number; y: number; speed: number; size: number; sway: number; phase: number; hue: number }

const PARTICLES: Particle[] = (() => {
  const rand = prng(2024);
  return Array.from({ length: 140 }, () => ({
    x: rand(), y: rand(), speed: 0.012 + rand() * 0.03, size: 0.6 + rand() * 1.8,
    sway: 0.004 + rand() * 0.012, phase: rand() * Math.PI * 2, hue: rand(),
  }));
})();

/**
 * Clock for ambient motion. In a loop, each angular speed becomes the nearest whole
 * number of cycles per loop (possibly none), so the last frame flows into the first.
 */
interface Clock { t: number; speed(radPerSec: number): number }

function clockFor(frame: Frame): Clock {
  if (!frame.preset.loop) return { t: frame.t, speed: (w) => w };
  const d = frame.duration;
  return { t: frame.local, speed: (w) => (Math.round((w * d) / (2 * Math.PI)) * 2 * Math.PI) / d };
}

/** Animation envelope: intro rise, outro fade, both 1 in a loop. */
function envelope(frame: Frame): { intro: number; outro: number; text: number } {
  if (!frame.preset.intro) return { intro: 1, outro: 1, text: 1 };
  const intro = ease(clamp(frame.local / 1.5));
  const outro = 1 - ease(clamp((frame.local - (frame.duration - 1.5)) / 1.5));
  const text = ease(clamp((frame.local - 0.5) / 1.2));
  return { intro, outro, text };
}

/** Glow colour: the band colours weighted by how strongly each band plays now. */
function dominantColour(bands: number[]): RGB {
  let r = 0, g = 0, b = 0, w = 0;
  bands.forEach((v, i) => {
    const weight = v ** 4 + 1e-6;
    const c = RGBS[i];
    r += c[0] * weight; g += c[1] * weight; b += c[2] * weight; w += weight;
  });
  return [r / w, g / w, b / w];
}

interface Layout {
  cover: Rect | null;
  titleY: number;
  titleX: number;
  textAlign: CanvasTextAlign;
  textWidth: number;
  lyricY: number;
  barsBase: number;   // baseline y
  barsHeight: number; // tallest bar
  barsLeft: number;
  barsWidth: number;
  scale: number;      // type scale relative to 1080 px wide
}

function layout(frame: Frame, hasCover: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  const showText = frame.preset.text && frame.params.showText !== false;
  if (W > H) {
    // 16:9: cover left, text right, bars across the bottom.
    const scale = H / 1080;
    const coverSize = Math.round(H * 0.5);
    const cover = hasCover ? { x: s.x + Math.round(W * 0.06), y: Math.round(H * 0.16), w: coverSize, h: coverSize } : null;
    const textX = cover ? cover.x + cover.w + Math.round(W * 0.05) : W / 2;
    return {
      cover,
      titleX: textX,
      titleY: cover ? cover.y + Math.round(coverSize * 0.18) : Math.round(H * 0.3),
      textAlign: cover ? "left" : "center",
      textWidth: cover ? s.x + s.w - textX : s.w * 0.8,
      lyricY: cover ? cover.y + Math.round(coverSize * 0.62) : Math.round(H * 0.52),
      barsBase: Math.round(H * 0.9),
      barsHeight: Math.round(H * 0.17),
      barsLeft: 0,
      barsWidth: W,
      scale,
    };
  }
  // 9:16, top to bottom inside the safe area: cover, title, lyrics band, bars.
  const scale = W / 1080;
  const lyricsBand = frame.hasLyrics ? Math.round(250 * scale) : 0;
  const titleBand = showText ? Math.round(150 * scale) : 0;
  const barsHeight = Math.round(s.h * (hasCover ? (frame.hasLyrics ? 0.17 : 0.2) : 0.3));
  const gap = Math.round(40 * scale);
  const coverRoom = s.h - barsHeight - lyricsBand - titleBand - gap * 2;
  const coverSize = Math.round(Math.min(s.w * (showText ? 0.88 : 1), coverRoom));
  const cover = hasCover ? { x: Math.round((W - coverSize) / 2), y: s.y, w: coverSize, h: coverSize } : null;
  const contentTop = cover ? cover.y + cover.h + gap : s.y + Math.round((s.h - barsHeight - lyricsBand - titleBand) * 0.42);
  const titleY = contentTop + Math.round(55 * scale);
  return {
    cover,
    titleX: W / 2,
    titleY,
    textAlign: "center",
    textWidth: s.w,
    lyricY: contentTop + titleBand + Math.round(90 * scale),
    barsBase: s.y + s.h,
    barsHeight,
    barsLeft: 0,
    barsWidth: W,
    scale,
  };
}

function drawBackground(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, colour: RGB, env: number, clock: Clock): void {
  const { width: W, height: H, features: f, params } = frame;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  const glow = Number(params.glow ?? 0.7);
  const pulse = f.pulse * Number(params.pulse ?? 0.6);

  // Slow aurora: two large soft blobs that drift with time, lit by the mix.
  const wave = (w: number, phase = 0) => Math.sin(clock.t * clock.speed(w) + phase);
  const blobs: [number, number, number, RGB][] = [
    [0.25 + 0.15 * wave(0.105), 0.3 + 0.1 * wave(0.065, Math.PI / 2), 0.9, spectrumAt(0.35 + 0.15 * wave(0.05))],
    [0.75 + 0.15 * wave(0.085, Math.PI / 2), 0.7 + 0.1 * wave(0.055), 0.8, spectrumAt(0.7 + 0.2 * wave(0.04, Math.PI / 2))],
  ];
  for (const [bx, by, br, c] of blobs) {
    const r = Math.max(W, H) * br * 0.6;
    const g = ctx.createRadialGradient(bx * W, by * H, 0, bx * W, by * H, r);
    g.addColorStop(0, rgba(c, (0.07 + 0.1 * f.level) * glow * env));
    g.addColorStop(1, rgba(c, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Main glow behind the cover (or the centre), in the colour of what is playing.
  const cx = L.cover ? L.cover.x + L.cover.w / 2 : W / 2;
  const cy = L.cover ? L.cover.y + L.cover.h / 2 : H * 0.42;
  const r = Math.max(W, H) * (0.42 + 0.06 * pulse);
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  const a = (0.22 + 0.4 * f.level + 0.25 * pulse) * glow * env;
  g.addColorStop(0, rgba(colour, a));
  g.addColorStop(0.45, rgba(colour, a * 0.35));
  g.addColorStop(1, rgba(colour, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Floor glow under the bars.
  const fg = ctx.createRadialGradient(W / 2, L.barsBase, 0, W / 2, L.barsBase, W * 0.7);
  fg.addColorStop(0, rgba(spectrumAt(0.15), (0.12 + 0.25 * f.bands[0] + 0.15 * pulse) * glow * env));
  fg.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = fg;
  ctx.fillRect(0, L.barsBase - W * 0.7, W, W * 1.4);
}

function drawParticles(ctx: CanvasRenderingContext2D, frame: Frame, env: number, clock: Clock): void {
  const { width: W, height: H, features: f } = frame;
  const air = clamp(0.25 + 0.5 * f.bands[4] + 0.6 * f.bands[5]);
  const s = Math.min(W, H) / 1080;
  for (const p of PARTICLES) {
    const rise = clock.speed(p.speed * 2 * Math.PI) / (2 * Math.PI);
    const y = ((p.y - clock.t * rise) % 1 + 1) % 1;
    const x = p.x + Math.sin(clock.t * clock.speed(0.6) + p.phase) * p.sway;
    const twinkle = 0.5 + 0.5 * Math.sin(clock.t * clock.speed(2.3) + p.phase * 3);
    const alpha = (0.15 + 0.55 * air * twinkle) * env;
    ctx.fillStyle = rgba(spectrumAt(p.hue), alpha);
    const size = p.size * s * (1 + f.pulse * 0.6);
    ctx.fillRect(x * W, y * H, size, size);
  }
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawCover(ctx: CanvasRenderingContext2D, frame: Frame, rect: Rect, colour: RGB, env: { intro: number; outro: number }): void {
  const f = frame.features;
  const pulse = f.pulse * Number(frame.params.pulse ?? 0.6);
  const scale = (0.94 + 0.06 * env.intro) * (1 + 0.025 * pulse + 0.01 * f.level);
  const w = rect.w * scale, h = rect.h * scale;
  const x = rect.x + (rect.w - w) / 2, y = rect.y + (rect.h - h) / 2;
  const radius = Math.round(rect.w * 0.035);
  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  ctx.shadowColor = rgba(colour, 0.55 + 0.35 * pulse);
  ctx.shadowBlur = rect.w * (0.08 + 0.05 * pulse);
  ctx.fillStyle = "#000";
  roundedRect(ctx, x, y, w, h, radius);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.clip();
  ctx.drawImage(frame.cover!, x, y, w, h);
  // Edge light in the glow colour.
  ctx.lineWidth = Math.max(2, rect.w * 0.004);
  ctx.strokeStyle = rgba(colour, 0.22 + 0.35 * pulse);
  roundedRect(ctx, x + ctx.lineWidth / 2, y + ctx.lineWidth / 2, w - ctx.lineWidth, h - ctx.lineWidth, radius);
  ctx.stroke();
  ctx.restore();
}

function barsPerSide(frame: Frame): number {
  return Math.round((Number(frame.params.bars ?? 64) / 2) * Math.max(1, frame.width / 1080));
}

/** Bar values for one side, low frequencies first, from the 64-bin spectrum. */
function sideValues(spectrum: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count);
  const n = spectrum.length;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * n, b = ((i + 1) / count) * n;
    let v = 0;
    for (let k = Math.floor(a); k < Math.max(Math.floor(a) + 1, Math.ceil(b)); k++) v = Math.max(v, spectrum[Math.min(k, n - 1)]);
    out[i] = v;
  }
  return out;
}

function drawBars(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, env: number, peaks: Float32Array | null): void {
  const f = frame.features;
  // The bar count is per 1080 px of width, so wide frames keep the same bar size.
  const perSide = barsPerSide(frame);
  const total = perSide * 2;
  const values = sideValues(f.spectrum, perSide);
  const pulse = f.pulse * Number(frame.params.pulse ?? 0.6);
  const pitch = L.barsWidth / total;
  const barW = Math.max(2, pitch * 0.5);
  const lift = 1 + 0.08 * pulse;
  const base = L.barsBase;
  for (let side = 0; side < 2; side++) {
    for (let i = 0; i < perSide; i++) {
      // Bass in the middle, treble at the edges.
      const slot = side === 0 ? perSide - 1 - i : perSide + i;
      const x = L.barsLeft + slot * pitch + (pitch - barW) / 2;
      const v = Math.pow(values[i], 1.6) * env * lift;
      const h = Math.max(3 * L.scale, v * L.barsHeight);
      const c = spectrumAt(i / (perSide - 1));
      ctx.fillStyle = rgba(c, 0.95);
      ctx.fillRect(x, base - h, barW, h);
      // Soft reflection on the floor.
      ctx.fillStyle = rgba(c, 0.16);
      ctx.fillRect(x, base + 4 * L.scale, barW, h * 0.6);
      if (peaks) {
        const ph = Math.max(h, Math.pow(peaks[i], 1.6) * env * lift * L.barsHeight);
        ctx.fillStyle = rgba(c, 0.85);
        ctx.fillRect(x, base - ph - 6 * L.scale, barW, 2.5 * L.scale);
      }
    }
  }
  // Fade the reflection into the floor.
  const fade = ctx.createLinearGradient(0, base, 0, base + L.barsHeight * 0.65);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(1, "rgba(0,0,0,1)");
  ctx.fillStyle = fade;
  ctx.fillRect(0, base + 2, frame.width, L.barsHeight * 0.65);
}

function fontFor(text: string, weight: number, size: number): string {
  return ARABIC.test(text)
    ? `${weight} ${size}px "${ARABIC_FONT}", "${DISPLAY_FONT}", sans-serif`
    : `${weight} ${size}px "${DISPLAY_FONT}", "${ARABIC_FONT}", sans-serif`;
}

/** Splits text into at most maxLines lines that fit width, shrinking the font when needed. */
function fitText(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, width: number, maxLines: number): { lines: string[]; size: number } {
  for (let s = size; s >= size * 0.5; s *= 0.92) {
    ctx.font = fontFor(text, weight, Math.round(s));
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (ctx.measureText(next).width <= width || !current) current = next;
      else { lines.push(current); current = word; }
    }
    if (current) lines.push(current);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= width)) return { lines, size: Math.round(s) };
  }
  ctx.font = fontFor(text, weight, Math.round(size * 0.5));
  return { lines: [text], size: Math.round(size * 0.5) };
}

function spectrumGradient(ctx: CanvasRenderingContext2D, x0: number, x1: number): CanvasGradient {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  SPECTRUM.forEach((c, i) => g.addColorStop(i / (SPECTRUM.length - 1), c));
  return g;
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const big = L.cover ? 52 : 88;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = L.textAlign;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#fff";
  ctx.letterSpacing = `${Math.round(2 * L.scale)}px`;
  const title = fitText(ctx, frame.title.toUpperCase(), 700, big * L.scale, L.textWidth, 2);
  let y = L.titleY;
  for (const line of title.lines) {
    ctx.font = fontFor(line, 700, title.size);
    ctx.fillText(line, L.titleX, y);
    y += title.size * 1.15;
  }
  // Spectrum underline that breathes with the music.
  const lineW = Math.min(L.textWidth, 220 * L.scale) * (0.7 + 0.3 * frame.features.level);
  const lx = L.textAlign === "center" ? L.titleX - lineW / 2 : L.titleX;
  ctx.fillStyle = spectrumGradient(ctx, lx, lx + lineW);
  ctx.fillRect(lx, y - title.size * 0.55, lineW, Math.max(2, 4 * L.scale));
  if (frame.artist) {
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    ctx.letterSpacing = `${Math.round(6 * L.scale)}px`;
    const artistSize = Math.round(26 * L.scale);
    ctx.font = fontFor(frame.artist, 400, artistSize);
    ctx.fillText(frame.artist.toUpperCase(), L.titleX, y + artistSize * 0.9);
  }
  ctx.restore();
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, alpha: number): void {
  const lyric = frame.lyric;
  if (!lyric) return;
  const rtl = ARABIC.test(lyric.text);
  const appear = ease(clamp(lyric.progress * 8));
  ctx.save();
  ctx.globalAlpha = alpha * appear;
  ctx.textAlign = L.textAlign;
  ctx.textBaseline = "alphabetic";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.letterSpacing = rtl ? "0px" : `${Math.round(1 * L.scale)}px`;
  const fit = fitText(ctx, lyric.text, 700, (rtl ? 64 : 58) * L.scale, L.textWidth, 2);
  const lineH = fit.size * (rtl ? 1.45 : 1.2);
  const rise = (1 - appear) * 18 * L.scale;
  const total = fit.lines.length;
  // Each wrapped line takes its share of the sweep, in reading order.
  fit.lines.forEach((line, i) => {
    const y = L.lyricY + i * lineH + rise;
    ctx.font = fontFor(line, 700, fit.size);
    const w = ctx.measureText(line).width;
    const left = L.textAlign === "center" ? L.titleX - w / 2 : L.titleX;
    ctx.fillStyle = "rgba(255,255,255,0.28)";
    ctx.fillText(line, L.titleX, y);
    const local = clamp(lyric.progress * total - i);
    if (local > 0) {
      ctx.save();
      ctx.beginPath();
      const sweep = w * local;
      if (rtl) ctx.rect(left + w - sweep, y - fit.size * 1.3, sweep + 2, fit.size * 1.9);
      else ctx.rect(left - 2, y - fit.size * 1.3, sweep + 2, fit.size * 1.9);
      ctx.clip();
      ctx.fillStyle = spectrumGradient(ctx, left, left + w);
      ctx.fillText(line, L.titleX, y);
      ctx.restore();
    }
  });
  if (lyric.next) {
    const nextRtl = ARABIC.test(lyric.next);
    ctx.direction = nextRtl ? "rtl" : "ltr";
    ctx.globalAlpha = alpha * 0.4 * appear;
    ctx.fillStyle = "#fff";
    const nf = fitText(ctx, lyric.next, 400, 34 * L.scale, L.textWidth, 1);
    ctx.font = fontFor(lyric.next, 400, nf.size);
    ctx.fillText(nf.lines[0], L.titleX, L.lyricY + total * lineH + nf.size * 0.6 + rise);
  }
  ctx.restore();
}

function drawFinish(ctx: CanvasRenderingContext2D, frame: Frame, outro: number): void {
  const { width: W, height: H } = frame;
  const grain = Number(frame.params.grain ?? 0.5);
  if (grain > 0) {
    const tile = getGrainTile();
    const rand = prng(frame.index * 7919 + 17);
    const pattern = ctx.createPattern(tile as CanvasImageSource, "repeat")!;
    pattern.setTransform(new DOMMatrix().translate(Math.floor(rand() * 256), Math.floor(rand() * 256)));
    ctx.save();
    ctx.globalAlpha = 0.07 * grain;
    ctx.globalCompositeOperation = "overlay";
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.65)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  if (outro < 1) {
    ctx.fillStyle = `rgba(0,0,0,${1 - outro})`;
    ctx.fillRect(0, 0, W, H);
  }
}

export const prism: Style = {
  id: "prism",
  name: "Prisma Spectrum",
  params: [
    { key: "pulse", label: "Kick pulse", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "glow", label: "Glow", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "bars", label: "Bars", kind: "choice", choices: [32, 64, 96], default: 64 },
    { key: "peaks", label: "Peak caps", kind: "toggle", default: true },
    { key: "particles", label: "Particles", kind: "toggle", default: true },
    { key: "showCover", label: "Show cover", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const hasCover = !!frame.cover && frame.params.showCover !== false;
    const L = layout(frame, hasCover);
    const env = envelope(frame);
    const colour = dominantColour(frame.features.mood);
    const showText = frame.preset.text && frame.params.showText !== false;
    const clock = clockFor(frame);
    drawBackground(ctx, frame, L, colour, env.intro, clock);
    if (frame.params.particles !== false) drawParticles(ctx, frame, env.intro, clock);
    if (L.cover) drawCover(ctx, frame, L.cover, colour, env);
    if (showText) drawTitle(ctx, frame, L, env.text);
    drawLyrics(ctx, frame, L, env.text);
    drawBars(ctx, frame, L, env.intro, frame.params.peaks === false ? null : sideValues(frame.features.peaks, barsPerSide(frame)));
    drawFinish(ctx, frame, env.outro);
  },
};
