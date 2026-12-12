import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Style } from "../types";
import { ARABIC, LYRIC_FONT, TAU, clamp, drive, musicClock, displayFont, drawFinish, envelope, isBacking, prng, recentKicks, spring, type Clock, drawScale } from "./common";
import { chosenPalette, makeCanvas, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- sky ---------- */

interface Star { x: number; y: number; size: number; phase: number; rate: number }

const STARS: Star[] = (() => {
  const rand = prng(808);
  return Array.from({ length: 240 }, () => ({ x: rand(), y: rand() ** 1.4 * 0.8, size: rand() ** 3, phase: rand() * TAU, rate: 0.5 + rand() * 2 }));
})();

function drawSky(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#010104");
  g.addColorStop(0.6, rgba(mixRGB(pal.deep, [4, 8, 22], 0.5), 1));
  g.addColorStop(1, rgba(mixRGB(pal.deep, pal.accents[0], 0.12), 1));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const air = (f.mood[4] + f.mood[5]) / 2;
  for (const s of STARS) {
    const tw = 0.55 + 0.45 * Math.sin(clock.t * clock.speed(s.rate) + s.phase);
    const a = (0.25 + 0.6 * s.size) * tw * (0.7 + 0.5 * air) * env;
    const r = (0.6 + 1.8 * s.size) * (W / 1080);
    ctx.fillStyle = `rgba(255,255,255,${clamp(a)})`;
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, r, 0, TAU);
    ctx.fill();
  }
}

/* ---------- aurora ---------- */

const fields = new Map<string, { canvas: Canvas; image: ImageData; acc: Float32Array }>();

/**
 * The aurora on a coarse grid: for each curtain, a wavering hem with light rising above it in
 * fine vertical rays, coloured from hem to crown, all added together and drawn large.
 */
function drawAurora(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): Canvas {
  const { width: W, height: H, features: f } = frame;
  const amount = Number(frame.params.glow ?? 0.75);
  const gw = Math.round((W > H ? 300 : 230) * Math.max(0.5, drawScale(ctx))), gh = Math.round((gw * H) / W);
  const key = `${gw}x${gh}`;
  let field = fields.get(key);
  if (!field) {
    const canvas = makeCanvas(gw, gh);
    field = { canvas, image: (canvas.getContext("2d") as CanvasRenderingContext2D).createImageData(gw, gh), acc: new Float32Array(gw * gh * 3) };
    fields.set(key, field);
  }
  const { acc, image } = field;
  acc.fill(0);
  const spec = f.echo;
  const usable = spec.length * 0.8;
  const d0 = drive(frame);
  // Each kick drum sends a surge through the aurora: the curtains flare and stretch upward,
  // a band of light climbs them, and their folds shake and settle.
  const kicks = recentKicks(frame, 1.6);
  let surge = 0;
  for (const k of kicks) surge += k.strength * clamp(k.age / 0.04) * Math.exp(-k.age / 0.45);
  surge = Math.min(1.4, surge);
  // The sustained low end makes them taller and folds them deeper.
  const lift = (0.6 + 0.5 * f.energy + 0.35 * d0.bass) * (1 + 0.4 * surge);
  const s = (w: number) => clock.t * clock.speed(w);
  const wide = W > H;
  // Choruses carry the crowns into further colours of the palette.
  const n = pal.accents.length;
  const lift2 = clamp((f.energy - 0.35) * 2.2);
  const crown = (i: number) => mixRGB(pal.accents[i % n], pal.accents[(i + 2) % n], lift2 * 0.8);
  const curtains = [
    { base: wide ? 0.52 : 0.46, height: 0.3, c0: pal.accents[4 % n] ?? pal.accents[0], c1: crown(2), phase: 0 },
    { base: wide ? 0.42 : 0.36, height: 0.22, c0: pal.accents[3 % n], c1: crown(1), phase: 2.1 },
    { base: wide ? 0.6 : 0.56, height: 0.18, c0: pal.accents[5 % n] ?? pal.accents[0], c1: crown(0), phase: 4.2 },
  ];
  for (const c of curtains) {
    for (let x = 0; x < gw; x++) {
      const u = x / gw;
      // The hem waves slowly; the music lifts it, mirrored from the middle so bass sits at the centre.
      const m = Math.abs(u - 0.5) * 2;
      const v = spec[Math.min(spec.length - 1, Math.floor(m * usable))];
      const fold = 1 + 1.3 * d0.bass;
      let shake = 0;
      for (const [ki, k] of kicks.entries()) shake += k.strength * spring(k.age, 1.6, 0.5) * Math.sin(u * (7 + ki * 3) + c.phase + ki);
      const hem = c.base + 0.05 * fold * Math.sin(u * 5.1 + s(0.09) + c.phase) + 0.025 * fold * Math.sin(u * 13.7 - s(0.14) + c.phase * 2) + 0.03 * shake - 0.035 * d0.bass;
      const height = c.height * (0.35 + 0.9 * v) * lift;
      // Fine rays shimmer faster with the highs.
      const rays = (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(u * 61 + s(0.8) + c.phase)) * (0.6 + 0.4 * Math.sin(u * 23 - s(0.5)))) * (1 + 0.25 * surge);
      const hemY = hem * gh, top = (hem - height) * gh, ceiling = (hem - height * 1.6) * gh;
      const y0 = Math.max(0, Math.floor(ceiling)), y1 = Math.min(gh - 1, Math.ceil(hemY + gh * 0.02));
      for (let y = y0; y <= y1; y++) {
        const d = (hemY - y) / Math.max(1, hemY - top); // 0 at the hem, 1 at the crown
        // Bright at the hem, fading through the crown to nothing, so no column ends abruptly.
        let k = d >= 0 ? Math.exp(-d * 2.6) * rays * clamp(d * 14 + 0.35) * clamp((1.6 - d) / 0.6) : Math.exp(d * 40) * 0.35;
        for (const kick of kicks) {
          const climb = kick.age * 1.6;
          if (climb < 1.8 && d >= 0) k *= 1 + 1.0 * kick.strength * Math.exp(-(((d - climb) / 0.14) ** 2)) * (1 - climb / 1.8);
        }
        if (k < 0.01) continue;
        const col = mixRGB(c.c0, c.c1, clamp(d * 1.2));
        const i = (y * gw + x) * 3;
        acc[i] += col[0] * k; acc[i + 1] += col[1] * k; acc[i + 2] += col[2] * k;
      }
    }
  }
  const data = image.data;
  const gain = 0.85 * amount * env;
  for (let p = 0, q = 0; p < data.length; p += 4, q += 3) {
    data[p] = Math.min(255, acc[q] * gain);
    data[p + 1] = Math.min(255, acc[q + 1] * gain);
    data[p + 2] = Math.min(255, acc[q + 2] * gain);
    data[p + 3] = 255;
  }
  const fg = field.canvas.getContext("2d") as CanvasRenderingContext2D;
  fg.putImageData(image, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(field.canvas as CanvasImageSource, 0, 0, W, H);
  // A second, softer pass for the glow around the light.
  ctx.globalAlpha = 0.5;
  ctx.drawImage(field.canvas as CanvasImageSource, -W * 0.02, -H * 0.02, W * 1.04, H * 1.04);
  ctx.restore();
  return field.canvas;
}

/* ---------- shooting stars ---------- */

/** Every so often, a meteor streaks across: more of them when the highs are lively. */
function drawMeteors(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, env: number): void {
  const highs = drive(frame).highs;
  const { width: W, height: H } = frame;
  const loop = frame.preset.loop;
  const t = loop ? frame.local : frame.t;
  // In a loop the slots divide it evenly and wrap, so a meteor crossing the seam carries on.
  const slots = loop ? Math.max(1, Math.round(frame.duration / 0.55)) : 0;
  const slot = loop ? frame.duration / slots : 0.55;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  for (let k = 0; k < 3; k++) {
    const n = Math.floor(t / slot) - k;
    const id = loop ? ((n % slots) + slots) % slots : n;
    const rand = prng(id * 977 + 13);
    if (rand() > 0.12 + 0.55 * highs) continue;
    const age = (t - n * slot) / 0.7;
    if (age < 0 || age > 1) continue;
    const x0 = W * (0.15 + rand() * 0.9), y0 = H * (0.05 + rand() * 0.3);
    const ang = Math.PI * (0.72 + rand() * 0.12), len = W * (0.18 + rand() * 0.2);
    const head = ease(age);
    const hx = x0 + Math.cos(ang) * len * head, hy = y0 + Math.sin(ang) * len * head;
    const tail = len * 0.35 * (1 - age * 0.5);
    const tx = hx - Math.cos(ang) * tail, ty = hy - Math.sin(ang) * tail;
    const g = ctx.createLinearGradient(tx, ty, hx, hy);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(1, rgba(mixRGB(pal.light, [255, 255, 255], 0.6), (1 - age) * env));
    ctx.strokeStyle = g;
    ctx.lineWidth = Math.max(1.2, 2.4 * (W / 1080));
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(hx, hy);
    ctx.stroke();
  }
  ctx.restore();
}

/* ---------- land ---------- */

function ridge(u: number, seed: number): number {
  return 0.5 * Math.sin(u * 6.3 + seed) + 0.25 * Math.sin(u * 15.1 + seed * 2) + 0.12 * Math.sin(u * 37 + seed * 3);
}

const LAKE = 0.9; // the far shore of the lake, as a fraction of the height

function drawLand(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, sky: Canvas, clock: Clock, env: number): void {
  const { width: W, height: H } = frame;
  const lake = H * LAKE;
  // The lake: dark water holding a wavering reflection of the sky.
  ctx.save();
  ctx.fillStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.55), 1);
  ctx.fillRect(0, lake, W, H - lake);
  ctx.beginPath();
  ctx.rect(0, lake, W, H - lake);
  ctx.clip();
  ctx.globalCompositeOperation = "screen";
  ctx.globalAlpha = 0.5 * env;
  // Seen at a low angle, the whole height of the aurora folds into the narrow lake.
  ctx.translate(0, H);
  ctx.scale(1, -1);
  const sh = sky.height;
  ctx.drawImage(sky as CanvasImageSource, 0, sh * 0.2, sky.width, sh * 0.5, 0, 0, W, H - lake);
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  for (let i = 0; i < 26; i++) {
    const v = (i + 0.5) / 26;
    const y = lake + v * (H - lake);
    const x = W * (((i * 0.37 + clock.t * clock.speed(0.05 + (i % 5) * 0.01)) % 1.4) - 0.2);
    ctx.fillStyle = rgba(pal.light, 0.06 * (1 - v) * env);
    ctx.fillRect(x, y, W * (0.12 + 0.2 * ((i * 7) % 5) / 5), 1.5 * (W / 1080));
  }
  ctx.restore();
  // Two mountain ridges down to the shore.
  const layers: [number, number, RGB][] = [
    [0.8, 0.05, mixRGB(pal.deep, [10, 14, 24], 0.4)],
    [0.86, 0.04, mixRGB(pal.deep, [0, 0, 0], 0.6)],
  ];
  layers.forEach(([base, amp, col], li) => {
    ctx.fillStyle = rgba(col, 1);
    ctx.beginPath();
    ctx.moveTo(0, lake);
    for (let i = 0; i <= 80; i++) {
      const u = i / 80;
      ctx.lineTo(u * W, Math.min(lake, (base - amp * (0.6 + ridge(u, li * 3 + 1))) * H));
    }
    ctx.lineTo(W, lake);
    ctx.closePath();
    ctx.fill();
  });
}

/* ---------- lyrics ---------- */

function lyricFont(text: string, size: number, backing: boolean): string {
  return ARABIC.test(text) ? `${backing ? 400 : 600} ${size}px "${ARABIC_FONT}", ${LYRIC_FONT}` : `${backing ? 400 : 500} ${size}px ${LYRIC_FONT}`;
}

function drawGlint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number): void {
  ctx.save();
  ctx.globalAlpha = a;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.18, y - r * 0.18); ctx.lineTo(x + r, y); ctx.lineTo(x + r * 0.18, y + r * 0.18);
  ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.18, y + r * 0.18); ctx.lineTo(x - r, y); ctx.lineTo(x - r * 0.18, y - r * 0.18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawLine(
  ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, text: string, start: number, end: number,
  cx: number, y: number, maxW: number, size: number, alpha: number, scale: number, sing: boolean,
): void {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.76 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = lyricFont(shown, px, backing);
  ctx.letterSpacing = rtl ? "0px" : `${Math.round(px * 0.04)}px`;
  const parts = shown.split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const space = ctx.measureText(" ").width;
  const rows: { words: { t: string; w: number; s: number; e: number }[]; width: number }[] = [];
  let row = { words: [] as { t: string; w: number; s: number; e: number }[], width: 0 };
  let at = start;
  for (const p of parts) {
    const d = ((p.length + 1.5) / total) * sung;
    const w = ctx.measureText(p).width;
    if (row.words.length && row.width + space + w > maxW) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + w;
    row.words.push({ t: p, w, s: at, e: at + d });
    at += d;
  }
  if (row.words.length) rows.push(row);
  const lineH = px * (rtl ? 1.5 : 1.25);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  rows.forEach((r, ri) => {
    let x = cx - r.width / 2;
    const ry = y + ri * lineH;
    for (const w of rtl ? [...r.words].reverse() : r.words) {
      const lit = sing ? ease(clamp((frame.t - w.s) / Math.max(0.12, w.e - w.s))) : 1;
      ctx.globalAlpha = alpha * (0.35 + 0.65 * lit) * (backing ? 0.85 : 1);
      ctx.fillStyle = rgba(mixRGB([255, 255, 255], pal.light, 0.2 * (1 - lit)), 1);
      ctx.shadowColor = rgba(mixRGB(pal.light, [255, 255, 255], 0.4), 0.9 * lit);
      ctx.shadowBlur = 20 * scale * lit;
      ctx.fillText(w.t, x, ry);
      // A star's glint as each word finishes.
      const since = frame.t - w.e;
      if (sing && since > -0.1 && since < 0.6 && !backing) {
        drawGlint(ctx, x + w.w + px * 0.08, ry - px * 0.72, px * 0.22 * (1 - since / 0.6), alpha * (1 - Math.abs(since - 0.1) / 0.6));
      }
      x += w.w + space;
    }
  });
  ctx.letterSpacing = "0px";
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, y: number, maxW: number, scale: number, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 60 : 64) * scale;
  const since = frame.t - lyric.start;
  ctx.save();
  if (lyric.prev && since < 0.6) {
    const out = ease(clamp(since / 0.5));
    drawLine(ctx, frame, pal, lyric.prev, 0, 1, cx, y - size * 0.6 * out, maxW, size, alpha * (1 - out), scale, false);
  }
  const inn = ease(clamp((since - (lyric.prev ? 0.15 : 0)) / 0.5));
  drawLine(ctx, frame, pal, lyric.text, lyric.start, lyric.end, cx, y + size * 0.4 * (1 - inn), maxW, size, alpha * inn, scale, true);
  ctx.restore();
}

export const aurora: Style = {
  id: "aurora",
  name: "Aurora",
  description: "Northern lights over a lake: curtains swelling with the bass and surging up on every kick drum, with lyrics that glow like starlight.",
  usesArt: false,
  params: [
    ...paletteParams(0),
    { key: "glow", label: "Aurora", kind: "range", min: 0, max: 1, step: 0.05, default: 0.75 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.3 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, 0);
    const env = envelope(frame);
    const clock = musicClock(frame);
    const { width: W, height: H, safeArea: s } = frame;
    const wide = W > H;
    const scale = wide ? H / 1080 : W / 1080;
    ctx.save();
    drawSky(ctx, frame, pal, clock, env.intro);
    const sky = drawAurora(ctx, frame, pal, clock, env.intro);
    drawMeteors(ctx, frame, pal, env.intro);
    drawLand(ctx, frame, pal, sky, clock, env.intro);
    if (frame.preset.text && frame.params.showText !== false && (frame.title || frame.artist)) {
      const size = Math.round(28 * scale);
      ctx.globalAlpha = env.text * 0.85;
      ctx.textAlign = "center";
      ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.7), 1);
      ctx.letterSpacing = `${Math.round(size * 0.32)}px`;
      ctx.font = displayFont(frame.title, 700, size);
      ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), W / 2, wide ? H * 0.12 : s.y - 30 * scale);
      ctx.letterSpacing = "0px";
      ctx.globalAlpha = 1;
    }
    drawLyrics(ctx, frame, pal, W / 2, wide ? H * 0.74 : H * 0.7, wide ? W * 0.6 : W * 0.82, scale, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
