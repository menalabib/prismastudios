import { ease } from "../brand";
import type { ActiveLyric, Frame, Style } from "../types";
import { ARABIC, clamp, clockFor, displayFont, drawFinish, drive, envelope, isBacking, musicTime, prng, type Drive, drawScale } from "./common";
import { chosenPalette, makeCanvas, mixRGB, paletteParams, rgba, type Palette } from "./palette";

const DIDOT = `Didot, "Bodoni 72", "Hoefler Text", Georgia, serif`;
const NASKH = `"Geeza Pro", "Noto Kufi Arabic", serif`;
const DUSK = 2;

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- noise ---------- */

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function noise(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number): number {
  let v = 0, a = 0.5;
  for (let o = 0; o < 4; o++) {
    v += a * noise(x, y);
    // Rotate and scale between octaves, so the layers don't line up.
    const nx = 1.6 * x + 1.2 * y, ny = -1.2 * x + 1.6 * y;
    x = nx; y = ny; a *= 0.5;
  }
  return v;
}

/* ---------- the ink ---------- */

const inks = new Map<string, { canvas: Canvas; image: ImageData; key: string }>();

/** Ink in water: noise folded into itself twice (domain warping), coloured from the palette. */
/** A burst of new ink dropped on a beat: where it landed, how far it has spread, how strong it still is, its colour. */
interface Drop { x: number; y: number; r: number; s: number; c: number }

function inkField(gw: number, gh: number, time: number, warp: number, ripple: { age: number; strength: number }, pal: Palette, d: Drive, drops: Drop[], turn: number): Canvas {
  const size = `${gw}x${gh}`;
  let entry = inks.get(size);
  if (!entry) {
    const canvas = makeCanvas(gw, gh);
    entry = { canvas, image: (canvas.getContext("2d") as CanvasRenderingContext2D).createImageData(gw, gh), key: "" };
    inks.set(size, entry);
  }
  // Thirty updates a second are plenty for something this slow; the preview reuses them between.
  const tq = Math.round(time * 30) / 30;
  const key = `${tq}|${warp.toFixed(2)}|${ripple.age.toFixed(2)}|${d.bass.toFixed(2)}|${d.mids.toFixed(2)}|${d.highs.toFixed(2)}|${turn.toFixed(3)}|${drops.map((p) => `${p.r.toFixed(3)}:${p.s.toFixed(2)}`).join(",")}`;
  if (entry.key === key) return entry.canvas;
  entry.key = key;
  const data = entry.image.data;
  // The palette drifts slowly round its colours, so the ink changes hue across the song.
  const n = pal.accents.length;
  const hue = (tq * 0.04) % n, hi0 = Math.floor(hue), hf = hue - hi0;
  const pick = (k: number) => mixRGB(pal.accents[(hi0 + k) % n], pal.accents[(hi0 + k + 1) % n], hf);
  // Body, edges and folds take colours spread across the palette, so the plumes mix contrasting hues.
  const deep = pal.deep, a0 = pick(0), a1 = pick(Math.max(1, Math.floor(n / 3))), a2 = pick(Math.max(2, Math.floor((2 * n) / 3))), light = pal.light;
  const dropColours = drops.map((p) => mixRGB(pal.accents[p.c % n], light, 0.35));
  const aspect = gh / gw;
  const ccx = 1.5, ccy = 1.5 * aspect;
  // The music pushes and pulls the water: the low end breathes it in and out from the centre,
  // the middle twists it, and the top end stirs fine turbulence.
  const breathe = 1 - 0.22 * d.bass + 0.08 * d.hit;
  const twist = 0.25 + 1.1 * d.mids;
  const stir = 0.12 * d.highs;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let px = (x / gw) * 3, py = (y / gh) * 3 * aspect;
      {
        const dx = (px - ccx) * breathe, dy = (py - ccy) * breathe;
        const dist = Math.hypot(dx, dy);
        // The whole water slowly turns with the song, and twists harder near the middle.
        const ang = twist * Math.exp(-dist * 0.55) + turn;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        px = ccx + dx * ca - dy * sa;
        py = ccy + dx * sa + dy * ca;
        if (stir > 0) { px += stir * (noise(px * 7 + tq, py * 7) - 0.5); py += stir * (noise(px * 7, py * 7 - tq) - 0.5); }
      }
      if (ripple.strength > 0) {
        const dx = px - 1.5, dy = py - 1.5 * aspect, d = Math.hypot(dx, dy) + 1e-4;
        const push = ripple.strength * Math.sin(d * 9 - ripple.age * 12) * Math.exp(-ripple.age * 2.2) * Math.exp(-d * 0.6);
        px += (dx / d) * push; py += (dy / d) * push;
      }
      const qx = fbm(px + 0.15 * tq, py), qy = fbm(px + 5.2, py + 1.3 - 0.12 * tq);
      const rx = fbm(px + warp * qx + 1.7 + 0.1 * tq, py + warp * qy + 9.2);
      const ry = fbm(px + warp * qx + 8.3, py + warp * qy + 2.8 - 0.08 * tq);
      const v = fbm(px + warp * rx, py + warp * ry);
      // Fresh ink from the beats, carried by the same currents as the rest.
      let fresh = 0, fr = 0, fg = 0, fb = 0;
      for (let k = 0; k < drops.length; k++) {
        const p = drops[k];
        const ddx = px + rx * 0.9 - p.x, ddy = py + ry * 0.9 - p.y;
        const e = p.s * Math.exp(-(ddx * ddx + ddy * ddy) / (p.r * p.r));
        if (e > 0.01) { fresh += e; fr += dropColours[k][0] * e; fg += dropColours[k][1] * e; fb += dropColours[k][2] * e; }
      }
      // Dark water, the ink's body, its cooler edges, and bright folds where it is densest.
      const body = clamp((v - 0.32) * 2.4) ** 1.6;
      const edge = clamp(Math.hypot(qx, qy) * 0.9 - 0.35) * body;
      const fold = clamp(rx * 1.2 - 0.45) * body;
      const hi = clamp((v - 0.6 + 0.08 * d.highs + 0.06 * d.hit) * 3.2) ** 2;
      let r = deep[0] + (a0[0] - deep[0]) * body, g = deep[1] + (a0[1] - deep[1]) * body, b = deep[2] + (a0[2] - deep[2]) * body;
      r += (a1[0] - r) * edge * 0.6; g += (a1[1] - g) * edge * 0.6; b += (a1[2] - b) * edge * 0.6;
      r += (a2[0] - r) * fold * 0.35; g += (a2[1] - g) * fold * 0.35; b += (a2[2] - b) * fold * 0.35;
      r += (light[0] - r) * hi; g += (light[1] - g) * hi; b += (light[2] - b) * hi;
      if (fresh > 0.01) {
        // New ink glows as it blooms, then settles into the water.
        const m = clamp(fresh * 1.4);
        r += (fr / fresh - r) * m; g += (fg / fresh - g) * m; b += (fb / fresh - b) * m;
        const glow = clamp(fresh - 0.4) * 0.6;
        r += (light[0] - r) * glow; g += (light[1] - g) * glow; b += (light[2] - b) * glow;
      }
      const k = (y * gw + x) * 4;
      data[k] = r; data[k + 1] = g; data[k + 2] = b; data[k + 3] = 255;
    }
  }
  (entry.canvas.getContext("2d") as CanvasRenderingContext2D).putImageData(entry.image, 0, 0);
  return entry.canvas;
}

function drawInk(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const motion = Number(frame.params.motion ?? 0.6);
  // Grid detail follows the drawing size: full for export, lighter in a small preview.
  const gw = Math.round((W > H ? 200 : 140) * Math.max(0.5, drawScale(ctx))), gh = Math.round((gw * H) / W);
  const d = drive(frame);
  const scaled: Drive = { bass: d.bass * motion * 1.4, mids: d.mids * motion * 1.4, highs: d.highs * motion * 1.4, hit: d.hit * motion };
  const warp = 2.2 + (1.6 * d.bass + 1.2 * f.energy) * motion * 1.6;
  const ripple = Number.isFinite(f.sinceBeat) && f.sinceBeat < 1.6
    ? { age: f.sinceBeat, strength: 0.16 * Number(frame.params.ripples ?? 0.6) * (0.4 + d.bass) }
    : { age: 0, strength: 0 };
  const speed = 0.35 + 0.35 * motion;
  // Each of the last few beats drops a burst of ink that blooms outward and fades as the current takes it.
  const aspect = H / W;
  const drops: Drop[] = [];
  if (f.beatIndex >= 0 && Number.isFinite(f.sinceBeat)) {
    const interval = f.beatPhase > 0.02 ? f.sinceBeat / f.beatPhase : 0.6;
    const amount = Number(frame.params.ripples ?? 0.6);
    for (let k = 0; k < 4; k++) {
      const age = f.sinceBeat + k * interval;
      if (age > 2.6) break;
      const rand = prng(f.beatIndex - k + 77);
      drops.push({
        x: 0.4 + rand() * 2.2, y: (0.4 + rand() * 2.2) * aspect,
        r: 0.12 + 0.55 * ease(clamp(age / 2.6)),
        s: (1 - age / 2.6) ** 1.3 * amount * (1 + 1.4 * d.bass),
        c: f.beatIndex - k,
      });
    }
  }
  const paint = (time: number, alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(inkField(gw, gh, time * speed, warp, ripple, pal, scaled, drops, time * speed * 0.12) as CanvasImageSource, 0, 0, W, H);
    ctx.restore();
  };
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.fillRect(0, 0, W, H);
  if (frame.preset.loop) {
    // The ink never repeats, so a loop dissolves into its own beginning.
    paint(frame.local, 1);
    paint(frame.local - frame.duration, frame.local / frame.duration);
  } else {
    // It flows on the song's own clock: faster when the music is louder.
    paint(musicTime(frame, clockFor(frame)), 1);
  }
  // The song's loudness lights the water from within.
  const glow = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, Math.max(W, H) * 0.7);
  glow.addColorStop(0, rgba(pal.light, (0.08 + 0.18 * f.level) * env));
  glow.addColorStop(1, rgba(pal.light, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-over";
  if (env < 1) {
    ctx.fillStyle = `rgba(0,0,0,${1 - env})`;
    ctx.fillRect(0, 0, W, H);
  }
}

/* ---------- lyrics from smoke ---------- */

function inkFont(text: string, size: number, backing: boolean): string {
  return ARABIC.test(text) ? `${backing ? 400 : 700} ${Math.round(size * 0.95)}px ${NASKH}` : `${backing ? "italic 400" : "400"} ${size}px ${DIDOT}`;
}

/** Text drawn only as its blurred shadow: smoke in the shape of the words. */
function smoke(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, blur: number, colour: string): void {
  ctx.save();
  ctx.shadowColor = colour;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = 10000;
  ctx.fillStyle = "#000";
  ctx.fillText(text, x - 10000, y);
  ctx.restore();
}

function drawLine(
  ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, text: string, start: number, end: number,
  cx: number, y: number, maxW: number, size: number, alpha: number, scale: number, dissolve: number,
): void {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.76 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = inkFont(shown, px, backing);
  const parts = shown.split(/\s+/).filter(Boolean);
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const space = ctx.measureText(" ").width;
  const rows: { words: { t: string; w: number; s: number }[]; width: number }[] = [];
  let row = { words: [] as { t: string; w: number; s: number }[], width: 0 };
  let at = start;
  for (const p of parts) {
    const w = ctx.measureText(p).width;
    if (row.words.length && row.width + space + w > maxW) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + w;
    row.words.push({ t: p, w, s: at });
    at += ((p.length + 1.5) / total) * sung;
  }
  if (row.words.length) rows.push(row);
  const lineH = px * (rtl ? 1.5 : 1.2);
  const ink = mixRGB([255, 252, 246], pal.light, 0.18);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  rows.forEach((r, ri) => {
    let x = cx - r.width / 2;
    for (const w of rtl ? [...r.words].reverse() : r.words) {
      // Condenses out of smoke when sung; dissolves back into it, rising, when the line is over.
      const form = ease(clamp((frame.t - w.s + 0.15) / 0.55));
      const gone = ease(dissolve);
      const rise = gone * px * 0.8;
      const wy = y + ri * lineH - rise;
      const blur = (1 - form) * px * 0.9 + gone * px * 1.1;
      const haze = alpha * (form > 0 ? 0.25 + 0.5 * (1 - form) + 0.4 * gone : 0) * (1 - gone * 0.7);
      if (haze > 0.01) smoke(ctx, w.t, x, wy, blur * scale + 2, rgba(mixRGB(ink, pal.light, 0.3), haze));
      const crisp = alpha * form * (1 - gone) * (backing ? 0.78 : 1);
      if (crisp > 0.01) {
        ctx.globalAlpha = crisp;
        ctx.fillStyle = rgba(ink, 1);
        ctx.shadowColor = rgba(mixRGB(pal.deep, [0, 0, 0], 0.5), 0.6);
        ctx.shadowBlur = 14 * scale;
        ctx.fillText(w.t, x, wy);
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }
      x += w.w + space;
    }
  });
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, y: number, maxW: number, scale: number, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 70 : 78) * scale;
  const since = frame.t - lyric.start;
  if (lyric.prev && since < 1) drawLine(ctx, frame, pal, lyric.prev, -100, -99, cx, y, maxW, size, alpha, scale, clamp(since / 0.9));
  const wait = lyric.prev ? 0.25 : 0;
  drawLine(ctx, frame, pal, lyric.text, lyric.start + wait, lyric.end, cx, y, maxW, size, alpha, scale, 0);
}

export const inkStyle: Style = {
  id: "ink",
  name: "Ink",
  description: "Ink swirling through water in your chosen colours, stirred by the bass and rippling on the beat, with lyrics that condense out of smoke and dissolve back into it.",
  usesArt: false,
  params: [
    ...paletteParams(DUSK),
    { key: "motion", label: "Swirl", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "ripples", label: "Beat ripples", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.35 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, DUSK);
    const env = envelope(frame);
    const { width: W, height: H, safeArea: s } = frame;
    const wide = W > H;
    const scale = wide ? H / 1080 : W / 1080;
    ctx.save();
    drawInk(ctx, frame, pal, env.intro);
    if (frame.preset.text && frame.params.showText !== false && (frame.title || frame.artist)) {
      const size = Math.round(28 * scale);
      ctx.globalAlpha = env.text * 0.88;
      ctx.textAlign = "center";
      ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.65), 1);
      ctx.letterSpacing = `${Math.round(size * 0.32)}px`;
      ctx.font = displayFont(frame.title, 700, size);
      ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), W / 2, wide ? H * 0.12 : s.y - 30 * scale);
      ctx.letterSpacing = "0px";
      ctx.globalAlpha = 1;
    }
    drawLyrics(ctx, frame, pal, W / 2, wide ? H * 0.56 : s.y + s.h * 0.55, wide ? W * 0.7 : W * 0.84, scale, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
