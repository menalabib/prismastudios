import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, LYRIC_FONT, TAU, clamp, drive, musicClock, displayFont, drawFinish, envelope, isBacking, prng, wave, type Clock, drawScale } from "./common";
import { PRISMA_PALETTE, blurredOf, makeCanvas, mixRGB, paletteOf, rgba, type Palette, sizedOf } from "./palette";

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- layout ---------- */

interface Layout {
  card: Rect | null;
  lyrics: { x: number; y: number; width: number; align: "center" | "left" };
  title: { x: number; y: number; align: "center" | "left" };
  scale: number;
}

function layout(frame: Frame, hasCover: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const size = Math.round(H * 0.58);
    const card = hasCover ? { x: Math.round(W * 0.1), y: Math.round((H - size) / 2), w: size, h: size } : null;
    const x = card ? card.x + card.w + Math.round(W * 0.07) : W / 2;
    const align = card ? "left" : "center";
    return {
      card,
      lyrics: { x, y: Math.round(H * 0.52), width: card ? s.x + s.w - x : W * 0.7, align },
      title: { x, y: card ? card.y + Math.round(40 * scale) : Math.round(H * 0.22), align },
      scale,
    };
  }
  const scale = W / 1080;
  const size = Math.round(W * (frame.hasLyrics ? 0.6 : 0.72));
  const top = s.y + Math.round((frame.hasLyrics ? 40 : s.h * 0.12) * scale);
  const card = hasCover ? { x: Math.round((W - size) / 2), y: top, w: size, h: size } : null;
  const below = card ? card.y + card.h : s.y + s.h * 0.3;
  return {
    card,
    lyrics: { x: W / 2, y: Math.round(below + 260 * scale), width: W * 0.82, align: "center" },
    title: { x: W / 2, y: Math.round(s.y - 40 * scale), align: "center" },
    scale,
  };
}

/* ---------- water ---------- */

function drawWater(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  // Water reads as water with a teal cast; the art's warmth stays in the light.
  const teal = frame.params.artWater === true ? 0 : 0.68;
  const deep = mixRGB(mixRGB(pal.deep, [0, 6, 18], 0.35), [2, 22, 34], teal);
  const mid = mixRGB(mixRGB(pal.accents[0], deep, 0.55), [10, 78, 96], teal);
  const surface = mixRGB(mixRGB(pal.light, mid, 0.35), [120, 210, 220], teal * 0.8);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgba(surface, 1));
  g.addColorStop(0.35, rgba(mid, 1));
  g.addColorStop(1, rgba(deep, 1));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  if (frame.cover && frame.params.showCover !== false) {
    // The art's colours, deep in the water.
    const art = blurredOf(frame.cover) as CanvasImageSource;
    const big = Math.max(W, H) * 1.5;
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.globalCompositeOperation = "soft-light";
    ctx.translate(W / 2 + W * 0.04 * wave(clock, 37), H / 2);
    ctx.rotate(0.05 * wave(clock, 53));
    ctx.drawImage(art, -big / 2, -big / 2, big, big);
    ctx.restore();
  }
  // Light falling from the surface, a little stronger as the song builds.
  const fall = ctx.createRadialGradient(W * 0.5, -H * 0.15, 0, W * 0.5, -H * 0.15, H * 1.1);
  fall.addColorStop(0, rgba(mixRGB(pal.light, [255, 255, 255], 0.4), (0.25 + 0.15 * f.energy) * glow * env));
  fall.addColorStop(1, rgba(pal.light, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = fall;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-over";
}

/* ---------- caustics ---------- */

const causticCanvases = new Map<string, { canvas: Canvas; image: ImageData; time: number; zoom: number }>();

/**
 * The bright web of light on a pool floor, from the well-known tileable water caustic
 * (after joltz0r and Dave Hoskins), evaluated on a coarse grid and drawn large.
 */
function causticField(gw: number, gh: number, time: number, zoom: number): { canvas: Canvas; image: ImageData } {
  const key = `${gw}x${gh}`;
  let entry = causticCanvases.get(key);
  if (!entry) {
    const canvas = makeCanvas(gw, gh);
    const g = canvas.getContext("2d") as CanvasRenderingContext2D;
    entry = { canvas, image: g.createImageData(gw, gh), time: NaN, zoom: NaN };
    causticCanvases.set(key, entry);
  }
  // The light moves slowly: 30 updates a second are plenty, and the preview can reuse them between.
  time = Math.round(time * 60) / 60; // in pattern time, which runs at half speed: 30 updates per second
  if (entry.time === time && entry.zoom === zoom) return entry;
  entry.time = time;
  entry.zoom = zoom;
  const data = entry.image.data;
  const iter = 5, inten = 0.005;
  const aspect = gh / gw;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const px = (x / gw) * TAU * zoom - 250, py = (y / gh) * TAU * zoom * aspect - 250;
      let ix = px, iy = py, c = 1;
      for (let n = 0; n < iter; n++) {
        const t = time * (1 - 3.5 / (n + 1));
        const nx = px + Math.cos(t - ix) + Math.sin(t + iy);
        const ny = py + Math.sin(t - iy) + Math.cos(t + ix);
        ix = nx; iy = ny;
        c += 1 / Math.hypot(px / (Math.sin(ix + t) / inten), py / (Math.cos(iy + t) / inten));
      }
      c /= iter;
      c = 1.17 - Math.pow(c, 1.4);
      const v = Math.min(1, Math.pow(Math.abs(c), 8) * 1.4);
      const k = (y * gw + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = v * 255;
      data[k + 3] = 255;
    }
  }
  return entry;
}

const blendCanvases = new Map<string, Canvas>();

function drawCaustics(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, env: number): void {
  const amount = Number(frame.params.caustics ?? 0.7);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  const gw = Math.round(170 * Math.max(0.5, drawScale(ctx))), gh = Math.round((gw * H) / W);
  // The light web tightens and loosens with the low end.
  const zoom = (W > H ? 3.4 : 2.2) * (1 - 0.1 * drive(frame).bass);
  const speed = 0.5;
  const tint = mixRGB(pal.light, [255, 255, 255], 0.45);
  const strength = (0.35 + 0.4 * f.energy + 0.2 * f.mood[2]) * amount * env;
  const paint = (time: number, alpha: number) => {
    const field = causticField(gw, gh, time * speed + 23, zoom);
    const key = `${gw}x${gh}`;
    let tinted = blendCanvases.get(key);
    if (!tinted) { tinted = makeCanvas(gw, gh); blendCanvases.set(key, tinted); }
    const tg = tinted.getContext("2d") as CanvasRenderingContext2D;
    tg.putImageData(field.image, 0, 0);
    tg.globalCompositeOperation = "multiply";
    tg.fillStyle = rgba(tint, 1);
    tg.fillRect(0, 0, gw, gh);
    tg.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = alpha * strength;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(tinted as CanvasImageSource, 0, 0, W, H);
    ctx.restore();
  };
  if (frame.preset.loop) {
    // The pattern never repeats on its own, so a loop dissolves into its own beginning.
    const w = frame.local / frame.duration;
    paint(frame.local, 1 - w);
    paint(frame.local - frame.duration, w);
  } else {
    paint(frame.features.flow, 1);
  }
}

/* ---------- floor ripples ---------- */

function drawRipple(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, cy: number, env: number): void {
  const f = frame.features;
  if (!Number.isFinite(f.sinceBeat) || f.sinceBeat > 1.4) return;
  const p = f.sinceBeat / 1.4;
  const r = Math.max(frame.width, frame.height) * (0.08 + 0.55 * ease(p));
  const a = (1 - p) * 0.1 * Number(frame.params.glow ?? 0.7) * env * (0.5 + f.mood[0]);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.strokeStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.5), a);
  ctx.lineWidth = frame.width * 0.03 * (1 - p * 0.5);
  ctx.shadowColor = rgba(pal.light, a);
  ctx.shadowBlur = frame.width * 0.03;
  ctx.beginPath();
  ctx.ellipse(cx, cy, r, r * 0.92, 0, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

/* ---------- the cover under water ---------- */

function drawCard(ctx: CanvasRenderingContext2D, frame: Frame, card: Rect, pal: Palette, clock: Clock, env: { intro: number; outro: number }): void {
  const f = frame.features;
  const motion = Number(frame.params.motion ?? 0.6);
  const cover = sizedOf(frame.cover!, card.w * 1.5);
  const radius = card.w * 0.03;
  const x = card.x + card.w * 0.01 * motion * wave(clock, 15), y = card.y + card.h * 0.012 * motion * wave(clock, 19, 1.2) + (1 - env.intro) * card.h * 0.06;
  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = card.w * 0.12;
  ctx.shadowOffsetY = card.h * 0.05;
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.beginPath();
  ctx.roundRect(x, y, card.w, card.h, radius);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  // Seen through moving water: thin bands of the art shifted by a slow wave, stronger with the low end.
  const iw = (cover as { width: number }).width, ih = (cover as { height: number }).height;
  const strips = 32;
  const amp = card.w * (0.004 + 0.01 * f.mood[0] + 0.004 * f.energy) * motion;
  ctx.drawImage(blurredOf(cover) as CanvasImageSource, x, y, card.w, card.h);
  for (let i = 0; i < strips; i++) {
    const v0 = i / strips, v1 = (i + 1) / strips;
    const shift = amp * Math.sin(v0 * TAU * 2.2 + clock.t * clock.speed(1.6)) + amp * 0.5 * Math.sin(v0 * TAU * 5.3 - clock.t * clock.speed(2.3));
    ctx.drawImage(cover, 0, v0 * ih, iw, (v1 - v0) * ih + 1, x + shift, y + v0 * card.h, card.w, (v1 - v0) * card.h + 1);
  }
  // A cool tint, as everything is under water.
  ctx.globalCompositeOperation = "soft-light";
  ctx.fillStyle = rgba(mixRGB(pal.accents[0], [20, 80, 140], 0.25), 0.25);
  ctx.fillRect(x, y, card.w, card.h);
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x + 0.75, y + 0.75, card.w - 1.5, card.h - 1.5, radius);
  ctx.stroke();
  ctx.restore();
}

/* ---------- bubbles ---------- */

interface Bubble { x: number; y: number; r: number; rise: number; sway: number; phase: number; band: number }

const BUBBLES: Bubble[] = (() => {
  const rand = prng(909);
  return Array.from({ length: 64 }, () => {
    const r = 0.003 + rand() * rand() * 0.016;
    return { x: rand(), y: rand(), r, rise: 0.03 + rand() * 0.06, sway: 0.004 + rand() * 0.01, phase: rand() * TAU, band: 3 + Math.floor(rand() * 3) };
  });
})();

function drawBubbles(ctx: CanvasRenderingContext2D, frame: Frame, clock: Clock, env: number): void {
  const amount = Number(frame.params.bubbles ?? 0.6);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  const unit = Math.max(W, H);
  for (const b of BUBBLES) {
    const level = f.mood[b.band];
    const a = clamp((level - 0.15) * 1.6) * amount * env;
    if (a < 0.02) continue;
    const rise = clock.speed(TAU * b.rise) / TAU;
    const y = 1 - ((((b.y + clock.t * rise) % 1) + 1) % 1);
    const x = b.x + b.sway * Math.sin(clock.t * clock.speed(2.2) + b.phase);
    const r = b.r * unit;
    ctx.strokeStyle = `rgba(255,255,255,${0.55 * a})`;
    ctx.lineWidth = Math.max(1, r * 0.14);
    ctx.beginPath();
    ctx.arc(x * W, y * H, r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = `rgba(255,255,255,${0.08 * a})`;
    ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.8 * a})`;
    ctx.beginPath();
    ctx.arc(x * W - r * 0.35, y * H - r * 0.35, r * 0.22, 0, TAU);
    ctx.fill();
  }
}

/* ---------- text ---------- */

function lyricFont(text: string, weight: number, size: number): string {
  return ARABIC.test(text) ? `${weight} ${size}px "${ARABIC_FONT}", ${LYRIC_FONT}` : `${weight} ${size}px ${LYRIC_FONT}`;
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const size = Math.round(30 * L.scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.9;
  ctx.textAlign = L.title.align;
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.7), 1);
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 12 * L.scale;
  ctx.letterSpacing = `${Math.round(size * 0.3)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  const text = [frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase();
  ctx.fillText(text, L.title.x, L.title.y);
  ctx.restore();
}

interface Word { text: string; width: number; start: number; end: number }

function wrapWords(ctx: CanvasRenderingContext2D, text: string, start: number, sung: number, width: number): { words: Word[]; width: number }[] {
  const parts = text.split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  const space = ctx.measureText(" ").width;
  const rows: { words: Word[]; width: number }[] = [];
  let row = { words: [] as Word[], width: 0 };
  let at = start;
  for (const p of parts) {
    const d = ((p.length + 1.5) / total) * sung;
    const w: Word = { text: p, width: ctx.measureText(p).width, start: at, end: at + d };
    at += d;
    const add = (row.words.length ? space : 0) + w.width;
    if (row.words.length && row.width + add > width) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + w.width;
    row.words.push(w);
  }
  if (row.words.length) rows.push(row);
  return rows;
}

/** Draws a line as floating words; returns its height. */
function floatLine(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, text: string, start: number, end: number,
  y: number, size: number, alpha: number, clock: Clock, sing: boolean,
): number {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.72 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = lyricFont(shown, backing ? 500 : 600, px);
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const rows = wrapWords(ctx, shown, start, sung, L.lyrics.width);
  const lineH = px * (rtl ? 1.5 : 1.2);
  const space = ctx.measureText(" ").width;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  rows.forEach((row, r) => {
    let x = L.lyrics.align === "center" ? L.lyrics.x - row.width / 2 : L.lyrics.x;
    const ordered = rtl ? [...row.words].reverse() : row.words;
    ordered.forEach((w, i) => {
      // Each word bobs on its own, as if floating.
      const bob = px * 0.05 * Math.sin(clock.t * clock.speed(1.7) + i * 1.3 + r * 2.1);
      const lit = sing ? ease(clamp((frame.t - w.start) / Math.max(0.12, w.end - w.start))) : 1;
      const base = backing ? 0.5 : 0.55;
      ctx.globalAlpha = alpha * (base + (1 - base) * lit) * (backing ? 0.85 : 1);
      ctx.fillStyle = "#fff";
      ctx.shadowColor = lit > 0 && lit < 1 ? rgba(pal.light, 0.85) : "rgba(0,0,0,0.3)";
      ctx.shadowBlur = (lit > 0 && lit < 1 ? 24 : 12) * L.scale;
      ctx.fillText(w.text, x, y + r * lineH + bob);
      x += w.width + space;
    });
  });
  return rows.length * lineH;
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, clock: Clock, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 64 : 70) * L.scale;
  const since = frame.t - lyric.start;
  ctx.save();
  if (lyric.prev && since < 1) {
    // The line before drifts up and away like a released bubble.
    const out = ease(clamp(since / 0.9));
    floatLine(ctx, frame, L, pal, lyric.prev, lyric.start - 10, lyric.start, L.lyrics.y - size * 2.2 * out, size * (1 - 0.2 * out), alpha * (1 - out), clock, false);
  }
  // The new line rises into place from below.
  const rise = ease(clamp(since / 0.7));
  floatLine(ctx, frame, L, pal, lyric.text, lyric.start, lyric.end, L.lyrics.y + (1 - rise) * size * 1.8, size, alpha * rise, clock, true);
  ctx.restore();
}

/* ---------- surface ---------- */

function drawSurface(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H } = frame;
  // The underside of the surface, shimmering at the top of the frame.
  const band = H * 0.09;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let i = 0; i < 3; i++) {
    const y = band * (0.3 + 0.25 * i) + band * 0.15 * wave(clock, 7 + i * 3, i);
    const g = ctx.createLinearGradient(0, y - band * 0.4, 0, y + band * 0.4);
    const a = (0.08 - i * 0.02) * env;
    g.addColorStop(0, rgba(pal.light, 0));
    g.addColorStop(0.5, rgba(mixRGB(pal.light, [255, 255, 255], 0.5), a));
    g.addColorStop(1, rgba(pal.light, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, y - band * 0.4, W, band * 0.8);
  }
  ctx.restore();
}

export const pool: Style = {
  id: "pool",
  name: "Pool Light",
  description: "Your art under water: shifting caustic light, rising bubbles and lyrics that float up into place.",
  usesArt: true,
  params: [
    { key: "glow", label: "Light", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "caustics", label: "Caustics", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "motion", label: "Water movement", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "bubbles", label: "Bubbles", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.35 },
    { key: "artWater", label: "Water tinted fully by the art", kind: "toggle", default: false },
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
    const centre = L.card ? { x: L.card.x + L.card.w / 2, y: L.card.y + L.card.h / 2 } : { x: frame.width / 2, y: frame.height * 0.45 };
    ctx.save();
    drawWater(ctx, frame, pal, clock, env.intro);
    drawRipple(ctx, frame, pal, centre.x, centre.y, env.intro);
    if (L.card) drawCard(ctx, frame, L.card, pal, clock, env);
    drawCaustics(ctx, frame, pal, env.intro);
    drawSurface(ctx, frame, pal, clock, env.intro);
    drawBubbles(ctx, frame, clock, env.intro);
    if (showText) drawTitle(ctx, frame, L, pal, env.text);
    drawLyrics(ctx, frame, L, pal, clock, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
