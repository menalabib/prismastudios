import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, TAU, clamp, musicClock, displayFont, drawFinish, envelope, isBacking, prng, wave, type Clock, drawScale } from "./common";
import { PRISMA_PALETTE, blurredOf, makeCanvas, mixRGB, paletteOf, rgba, type Palette, sizedOf } from "./palette";

const SERIF = `"Hoefler Text", Baskerville, Georgia, serif`;

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- layout ---------- */

interface Layout {
  horizon: number;
  card: Rect | null;
  lyrics: { x: number; y: number; width: number; align: "center" | "left" };
  title: { x: number; y: number; align: "center" | "left" };
  scale: number;
}

function layout(frame: Frame, hasCover: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const horizon = Math.round(H * 0.64);
    const size = Math.round(H * 0.46);
    const card = hasCover ? { x: Math.round(W * 0.12), y: Math.round(horizon - size - H * 0.07), w: size, h: size } : null;
    const x = card ? card.x + card.w + Math.round(W * 0.07) : W / 2;
    return {
      horizon, card,
      lyrics: { x, y: Math.round(horizon - H * 0.07), width: card ? s.x + s.w - x : W * 0.7, align: card ? "left" : "center" },
      title: { x, y: card ? card.y + Math.round(36 * scale) : Math.round(H * 0.2), align: card ? "left" : "center" },
      scale,
    };
  }
  const scale = W / 1080;
  const horizon = Math.round(H * (frame.hasLyrics ? 0.58 : 0.55));
  const size = Math.round(W * (frame.hasLyrics ? 0.56 : 0.64));
  const card = hasCover ? { x: Math.round((W - size) / 2), y: s.y + Math.round(30 * scale), w: size, h: size } : null;
  return {
    horizon, card,
    lyrics: { x: W / 2, y: Math.round(horizon - 70 * scale), width: W * 0.84, align: "center" },
    title: { x: W / 2, y: Math.round(s.y - 40 * scale), align: "center" },
    scale,
  };
}

/* ---------- the world above the water ---------- */

function drawSky(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  ctx.fillStyle = rgba(mixRGB(pal.deep, [4, 6, 14], 0.4), 1);
  ctx.fillRect(0, 0, W, H);
  if (frame.cover && frame.params.showCover !== false) {
    const art = blurredOf(frame.cover) as CanvasImageSource;
    const big = Math.max(W, H) * 1.5;
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.translate(W / 2 + W * 0.05 * wave(clock, 41), L.horizon * 0.5);
    ctx.rotate(clock.t * clock.speed(TAU / 160));
    ctx.drawImage(art, -big / 2, -big / 2, big, big);
    ctx.restore();
  } else {
    pal.accents.slice(0, 3).forEach((c, i) => {
      const x = W * (0.3 + 0.2 * i + 0.08 * wave(clock, 31 + i * 9, i)), y = L.horizon * (0.35 + 0.1 * i);
      const g = ctx.createRadialGradient(x, y, 0, x, y, W * 0.7);
      g.addColorStop(0, rgba(c, 0.3));
      g.addColorStop(1, rgba(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    });
  }
  // Night deepens upward; the light gathers along the far shore, brighter as the song lifts.
  const dark = ctx.createLinearGradient(0, 0, 0, L.horizon);
  dark.addColorStop(0, "rgba(0,0,0,0.55)");
  dark.addColorStop(1, "rgba(0,0,0,0.1)");
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, W, L.horizon);
  const shore = ctx.createRadialGradient(W / 2, L.horizon, 0, W / 2, L.horizon, W * 0.9);
  shore.addColorStop(0, rgba(pal.light, (0.22 + 0.18 * f.energy) * glow * env));
  shore.addColorStop(1, rgba(pal.light, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = shore;
  ctx.fillRect(0, 0, W, L.horizon);
  ctx.globalCompositeOperation = "source-over";
}

function drawCard(ctx: CanvasRenderingContext2D, frame: Frame, card: Rect, pal: Palette, clock: Clock, env: { intro: number; outro: number }): void {
  const motion = Number(frame.params.motion ?? 0.5);
  const y = card.y + card.h * 0.012 * motion * wave(clock, 17, 0.6) + (1 - env.intro) * card.h * 0.05;
  const x = card.x + card.w * 0.006 * motion * wave(clock, 23, 1.9);
  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  ctx.shadowColor = rgba(pal.light, 0.35);
  ctx.shadowBlur = card.w * 0.14;
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.beginPath();
  ctx.roundRect(x, y, card.w, card.h, card.w * 0.02);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  ctx.drawImage(sizedOf(frame.cover!, card.w * 1.5), x, y, card.w, card.h);
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

/* ---------- lyrics on the waterline ---------- */

function serif(text: string, weight: number, size: number): string {
  return ARABIC.test(text) ? `${weight} ${size}px "${ARABIC_FONT}", ${SERIF}` : `${weight} ${size}px ${SERIF}`;
}

function drawLine(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, text: string, start: number, end: number,
  y: number, size: number, alpha: number, sing: boolean,
): number {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.74 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = serif(shown, backing ? 400 : 600, px);
  const parts = shown.split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const space = ctx.measureText(" ").width;
  // Wrap upward: the last row rests on the waterline.
  const rows: { words: { t: string; w: number; s: number; e: number }[]; width: number }[] = [];
  let row = { words: [] as { t: string; w: number; s: number; e: number }[], width: 0 };
  let at = start;
  for (const p of parts) {
    const d = ((p.length + 1.5) / total) * sung;
    const w = ctx.measureText(p).width;
    if (row.words.length && row.width + space + w > L.lyrics.width) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + w;
    row.words.push({ t: p, w, s: at, e: at + d });
    at += d;
  }
  if (row.words.length) rows.push(row);
  const lineH = px * (rtl ? 1.5 : 1.18);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  rows.forEach((r, ri) => {
    const ry = y - (rows.length - 1 - ri) * lineH;
    let x = L.lyrics.align === "center" ? L.lyrics.x - r.width / 2 : L.lyrics.x;
    const ordered = rtl ? [...r.words].reverse() : r.words;
    for (const w of ordered) {
      const lit = sing ? ease(clamp((frame.t - w.s) / Math.max(0.12, w.e - w.s))) : 1;
      ctx.globalAlpha = alpha * (0.45 + 0.55 * lit) * (backing ? 0.85 : 1);
      ctx.fillStyle = rgba(mixRGB([255, 255, 255], pal.light, 0.15 * (1 - lit)), 1);
      ctx.shadowColor = rgba(pal.light, 0.8 * lit * (1 - lit) * 4);
      ctx.shadowBlur = 24 * L.scale;
      ctx.fillText(w.t, x, ry);
      x += w.w + space;
    }
  });
  return rows.length * lineH;
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 62 : 68) * L.scale;
  const since = frame.t - lyric.start;
  ctx.save();
  if (lyric.prev && since < 0.8) {
    // The line before sinks into the water as the new one surfaces.
    const sink = ease(clamp(since / 0.7));
    drawLine(ctx, frame, L, pal, lyric.prev, lyric.start - 10, lyric.start, L.lyrics.y + size * 0.6 * sink, size, alpha * (1 - sink), false);
  }
  const rise = ease(clamp(since / 0.6));
  drawLine(ctx, frame, L, pal, lyric.text, lyric.start, lyric.end, L.lyrics.y + size * 0.4 * (1 - rise), size, alpha * rise, true);
  ctx.restore();
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const size = Math.round(30 * L.scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.9;
  ctx.textAlign = L.title.align;
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.65), 1);
  ctx.letterSpacing = `${Math.round(size * 0.3)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), L.title.x, L.title.y);
  ctx.restore();
}

/* ---------- the water ---------- */

const scenes = new Map<string, Canvas>();

function sceneCanvas(W: number, H: number): Canvas {
  const key = `${W}x${H}`;
  let c = scenes.get(key);
  if (!c) { c = makeCanvas(W, H); scenes.set(key, c); }
  return c;
}

/** A soft, low-resolution copy of the scene: water never mirrors sharply. */
function softCopy(scene: Canvas, W: number, H: number): Canvas {
  const sw = Math.round(Math.min(W * 0.3, scene.width)), sh = Math.round(Math.min(H * 0.3, scene.height));
  const key = `soft${sw}x${sh}`;
  let c = scenes.get(key);
  if (!c) { c = makeCanvas(sw, sh); scenes.set(key, c); }
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.imageSmoothingQuality = "high";
  g.drawImage(scene as CanvasImageSource, 0, 0, sw, sh);
  return c;
}

function drawWater(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, scene: Canvas, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const soft = softCopy(scene, W, H);
  const k = soft.width / W;
  const motion = Number(frame.params.motion ?? 0.5);
  const depth = H - L.horizon;
  ctx.fillStyle = rgba(mixRGB(pal.deep, [2, 4, 10], 0.6), 1);
  ctx.fillRect(0, L.horizon, W, depth);
  // The scene above, mirrored: thin bands shifted by the swell, more the nearer they are.
  const strips = 90;
  const swell = (0.004 + 0.012 * f.mood[0] + 0.004 * f.energy) * W * motion;
  // Built at full strength off screen, so the overlapping bands don't show, then laid on the water once.
  const rkey = `refl${W}x${Math.ceil(depth)}`;
  let refl = scenes.get(rkey);
  if (!refl) { refl = makeCanvas(W, Math.ceil(depth)); scenes.set(rkey, refl); }
  const rc = refl.getContext("2d") as CanvasRenderingContext2D;
  rc.setTransform(1, 0, 0, 1, 0, 0);
  rc.clearRect(0, 0, refl.width, refl.height);
  rc.imageSmoothingQuality = "high";
  for (let i = 0; i < strips; i++) {
    const v0 = i / strips, v1 = (i + 1) / strips;
    const near = v0;
    const shift = swell * (0.25 + near * 1.6) * Math.sin(v0 * 40 * (1 - 0.4 * near) - clock.t * clock.speed(1.4)) +
      swell * 0.5 * Math.sin(v0 * 97 + clock.t * clock.speed(2.1));
    // Source rows run upward from the horizon, compressed a little toward the far edge.
    const srcY = (L.horizon - v1 * depth * 0.95) * k;
    const srcH = (v1 - v0) * depth * 0.95 * k;
    const y0 = Math.floor(v0 * depth), y1 = Math.ceil(v1 * depth) + 1;
    rc.save();
    rc.translate(0, y1);
    rc.scale(1, -1);
    // A little wider than the frame, so the sway never shows an edge.
    const pad = Math.ceil(swell * 3) + 2;
    rc.drawImage(soft as CanvasImageSource, 0, Math.max(0, srcY), soft.width, srcH, shift - pad, 0, W + pad * 2, y1 - y0);
    rc.restore();
  }
  ctx.save();
  ctx.globalAlpha = 0.5 * env;
  ctx.drawImage(refl as CanvasImageSource, 0, L.horizon);
  ctx.restore();
  // Deeper water swallows the reflection.
  const fade = ctx.createLinearGradient(0, L.horizon, 0, H);
  fade.addColorStop(0, rgba(pal.deep, 0.15));
  fade.addColorStop(1, rgba(mixRGB(pal.deep, [0, 0, 0], 0.6), 0.92));
  ctx.fillStyle = fade;
  ctx.fillRect(0, L.horizon, W, depth);
  // Glints along the surface, livelier with the highs.
  const rand = prng(77);
  const air = (f.mood[4] + f.mood[5]) / 2;
  ctx.globalCompositeOperation = "screen";
  for (let i = 0; i < 70; i++) {
    const v = rand() ** 1.6;
    const y = L.horizon + v * depth * 0.7;
    const x = rand() * W + Math.sin(clock.t * clock.speed(0.8 + rand()) + i) * W * 0.02;
    const len = W * (0.02 + rand() * 0.08) * (1 - v * 0.6);
    const a = (0.08 + 0.3 * air) * (1 - v) * (0.5 + 0.5 * Math.sin(clock.t * clock.speed(2 + rand() * 2) + i * 2.3)) * env;
    if (a <= 0.01) continue;
    ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.5), a);
    ctx.fillRect(x - len / 2, y, len, Math.max(1, (1 - v) * 2.5 * (W / 1080)));
  }
  ctx.globalCompositeOperation = "source-over";
  // The waterline itself.
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.4), 0.18 * env);
  ctx.fillRect(0, L.horizon - 1, W, 2);
}

/** Rings from the last few beats spreading across the surface, flattened by perspective. */
function drawRings(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, env: number): void {
  const amount = Number(frame.params.ripples ?? 0.6);
  const f = frame.features;
  if (amount <= 0 || f.beatIndex < 0 || !Number.isFinite(f.sinceBeat)) return;
  const { width: W, height: H } = frame;
  const interval = f.beatPhase > 0.02 ? f.sinceBeat / f.beatPhase : 0.6;
  const depth = H - L.horizon;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let k = 0; k < 4; k++) {
    const age = f.sinceBeat + k * interval;
    const life = 3;
    if (age > life) break;
    const rand = prng(f.beatIndex - k + 1000);
    const cx = W * (0.2 + rand() * 0.6), cy = L.horizon + depth * (0.12 + rand() * 0.45);
    const nearness = (cy - L.horizon) / depth;
    const r = W * (0.02 + 0.32 * ease(age / life)) * (0.5 + nearness);
    const a = (1 - age / life) * 0.35 * amount * env * (0.5 + 0.8 * f.mood[0]);
    ctx.strokeStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.5), a);
    ctx.lineWidth = Math.max(1, 3 * nearness * (W / 1080));
    for (const s of [1, 0.72]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * s, r * s * (0.12 + 0.18 * nearness), 0, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export const water: Style = {
  id: "water",
  name: "Still Water",
  description: "Your art floating over a calm, dark surface, mirrored in the water; beats drop ripples, and the lyrics rest on the waterline with their reflection wavering below.",
  usesArt: true,
  params: [
    { key: "glow", label: "Light", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "motion", label: "Swell", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "ripples", label: "Ripples", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.4 },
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
    // Everything above the water is drawn once off screen, then shown and mirrored.
    // Drawn at the same resolution as the frame itself, so a small preview stays cheap.
    const k = drawScale(ctx);
    const scene = sceneCanvas(Math.round(frame.width * k), Math.round(frame.height * k));
    const sc = scene.getContext("2d") as CanvasRenderingContext2D;
    sc.setTransform(k, 0, 0, k, 0, 0);
    drawSky(sc, frame, L, pal, clock, env.intro);
    if (L.card) drawCard(sc, frame, L.card, pal, clock, env);
    drawLyrics(sc, frame, L, pal, env.text);
    ctx.save();
    ctx.drawImage(scene as CanvasImageSource, 0, 0, scene.width, L.horizon * k, 0, 0, frame.width, L.horizon);
    drawWater(ctx, frame, L, pal, scene, clock, env.intro);
    drawRings(ctx, frame, L, pal, env.intro);
    if (showText) drawTitle(ctx, frame, L, pal, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
