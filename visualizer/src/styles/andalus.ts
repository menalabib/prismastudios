import { ease } from "../brand";
import type { ActiveLyric, FeatureTrack, Frame, Style } from "../types";
import { ARABIC, TAU, clamp, drive, musicClock, displayFont, drawFinish, envelope, isBacking, prng, recentKicks, spring, wave, type Clock } from "./common";
import { chosenPalette, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

const LATIN = `"Hoefler Text", Baskerville, Georgia, serif`;
const NASKH = `"Geeza Pro", "Noto Kufi Arabic", serif`;

/* ---------- the drums ---------- */

const KICK_SETTLE = 0.16; // seconds a kick's step takes to land

const sums = new WeakMap<FeatureTrack, Float32Array>();

/** Running total of kick strengths, so a frame can find how far every kick so far has carried it. */
function kickSums(track: FeatureTrack): Float32Array {
  let out = sums.get(track);
  if (!out) {
    out = new Float32Array(track.kicks.length + 1);
    track.kicks.forEach((k, i) => { out![i + 1] = out![i] + k.strength; });
    sums.set(track, out);
  }
  return out;
}

/**
 * How far the kick drums have moved things by this frame: steps that each land quickly and
 * stay (a count, and the same weighted by strength), plus the spring of the last few as they settle.
 * In a loop, only the loop's own kicks count, as shares of the loop's total so it ends where it began.
 */
interface Travel { count: number; weighted: number; bounce: number; total: number; kicks: number }

function kickTravel(frame: Frame): Travel {
  const recent = recentKicks(frame, 1.2);
  let bounce = 0;
  for (const k of recent) bounce += k.strength * spring(k.age, 2.2, 0.22);
  const land = (age: number) => 1 - Math.exp(-age / KICK_SETTLE * 3);
  if (frame.preset.loop) {
    const { start, end } = frame.range;
    let count = 0, weighted = 0, total = 0, kicks = 0;
    for (const k of frame.track.kicks) {
      if (k.time < start || k.time >= end) continue;
      total += k.strength;
      kicks++;
      const age = frame.local - (k.time - start);
      if (age < 0) continue;
      count += land(age);
      weighted += k.strength * land(age);
    }
    return { count, weighted, bounce, total, kicks };
  }
  const i = frame.features.kickIndex;
  const all = kickSums(frame.track);
  let count = i + 1, weighted = all[i + 1];
  for (const k of recent) { count -= 1 - land(k.age); weighted -= k.strength * (1 - land(k.age)); }
  return { count, weighted, bounce, total: all[all.length - 1], kicks: frame.track.kicks.length };
}

/* ---------- geometry ---------- */

/** A star polygon {n/k}: n points around a circle, each joined to the k-th next. */
function starPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, n: number, k: number, rot: number): void {
  const visited = new Set<number>();
  for (let start = 0; start < n; start++) {
    if (visited.has(start)) continue;
    let i = start;
    ctx.moveTo(cx + Math.cos(rot + (i / n) * TAU) * r, cy + Math.sin(rot + (i / n) * TAU) * r);
    do {
      visited.add(i);
      i = (i + k) % n;
      ctx.lineTo(cx + Math.cos(rot + (i / n) * TAU) * r, cy + Math.sin(rot + (i / n) * TAU) * r);
    } while (i !== start);
  }
}

/** Interlaced strapwork: a dark band with a gold line along it, so crossings read as woven. */
function strap(ctx: CanvasRenderingContext2D, gold: string | CanvasGradient, deep: RGB, width: number, alpha: number): void {
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = rgba(deep, 0.9);
  ctx.lineWidth = width * 2.6;
  ctx.stroke();
  ctx.strokeStyle = gold;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.globalAlpha = 1;
}

/* ---------- the screen of light ---------- */

/** The journey's zoom: how far in we are (whole levels plus a fraction), and where it zooms toward. */
interface Zoom { z: number; f: number; cx: number; cy: number }
const ZOOM_STEP = 2.6;

function drawLattice(
  ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, cx: number, cy: number, m: number, alpha: number, env: number,
  lit: { r: number; w: number } | null,
): void {
  if (alpha <= 0.01) return;
  const { width: W, height: H } = frame;
  const S = Math.min(W, H) * 0.17 * m;
  if (S < 6) return;
  const drift = (clock.t * clock.speed(TAU / 90)) / TAU * S;
  ctx.save();
  if (lit) {
    // Only a band around the travelling wave, drawn in bright gold.
    ctx.beginPath();
    ctx.arc(cx, cy, lit.r + lit.w, 0, TAU);
    ctx.arc(cx, cy, Math.max(0, lit.r - lit.w), 0, TAU, true);
    ctx.clip("evenodd");
  }
  ctx.beginPath();
  const x0 = cx - Math.ceil(cx / S + 1) * S + (drift % S), y0 = cy - Math.ceil(cy / S + 1) * S;
  for (let y = y0; y < H + S; y += S) for (let x = x0; x < W + S; x += S) starPath(ctx, x, y, S * 0.5, 8, 3, Math.PI / 8);
  ctx.globalAlpha = alpha;
  ctx.lineJoin = "miter";
  if (lit) {
    ctx.strokeStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.3), 0.9 * env);
    ctx.lineWidth = Math.max(1, S * 0.03);
    ctx.stroke();
  } else {
    ctx.strokeStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.55), 0.96);
    ctx.lineWidth = S * 0.15;
    ctx.stroke();
    ctx.strokeStyle = rgba(mixRGB(pal.accents[1] ?? pal.accents[0], pal.light, 0.3), 0.16 * env);
    ctx.lineWidth = Math.max(1, S * 0.012);
    ctx.stroke();
  }
  ctx.restore();
}

function drawScreen(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number, zoom: Zoom): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.fillRect(0, 0, W, H);
  // Light behind the lattice, swaying a little and brighter as the song builds.
  const lx = W * (0.5 + 0.12 * wave(clock, 23)), ly = H * (0.36 + 0.05 * wave(clock, 31, 1.4));
  const light = ctx.createRadialGradient(lx, ly, 0, lx, ly, Math.max(W, H) * 0.75);
  // The sustained low end brightens the light, and each kick flares it.
  const d = drive(frame);
  const bright = 0.55 + 0.25 * f.energy + 0.3 * d.bass + 0.35 * f.kick;
  light.addColorStop(0, rgba(mixRGB(pal.light, pal.accents[0], 0.25), bright * glow * env));
  light.addColorStop(0.45, rgba(pal.accents[0], (0.27 + 0.12 * f.energy + 0.12 * d.bass + 0.15 * f.kick) * glow * env));
  light.addColorStop(1, rgba(pal.accents[0], 0));
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
  // The carved screen, zooming with the journey: two scales cross-fade so the zoom never jumps.
  for (const [k, alpha] of [[zoom.f, 1 - zoom.f], [zoom.f - 1, zoom.f]] as const) {
    const m = Math.pow(ZOOM_STEP, k);
    drawLattice(ctx, frame, pal, clock, zoom.cx, zoom.cy, m, alpha, env, null);
  }
  // On each kick the carved screen catches the light: its gold edges flare and fade.
  if (f.kick > 0.03) {
    drawLattice(ctx, frame, pal, clock, zoom.cx, zoom.cy, Math.pow(ZOOM_STEP, zoom.f), f.kick * 0.55 * Number(frame.params.blooms ?? 0.6), env, { r: 0, w: Math.max(W, H) * 2 });
  }
  // Deepen toward the edges, as in a dim room.
  const v = ctx.createRadialGradient(W / 2, H * 0.42, Math.min(W, H) * 0.3, W / 2, H * 0.45, Math.hypot(W, H) * 0.65);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, rgba(mixRGB(pal.deep, [0, 0, 0], 0.5), 0.85));
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

/* ---------- the rosette ---------- */

function goldGradient(ctx: CanvasRenderingContext2D, pal: Palette, cx: number, cy: number, r: number): CanvasGradient {
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, rgba(mixRGB(pal.light, [255, 255, 255], 0.35), 1));
  g.addColorStop(0.45, rgba(pal.accents[0], 1));
  g.addColorStop(0.7, rgba(mixRGB(pal.light, [255, 255, 255], 0.2), 1));
  g.addColorStop(1, rgba(mixRGB(pal.accents[0], [0, 0, 0], 0.25), 1));
  return g;
}

function drawRosette(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, travel: Travel, cx: number, cy: number, R: number, env: number, spin = 0, halo = true): void {
  const f = frame.features;
  const motion = Number(frame.params.motion ?? 0.5);
  const gold = goldGradient(ctx, pal, cx, cy, R);
  const w = Math.max(1.2, R * 0.012);
  // Each ring drifts slowly, and on every kick clicks round a notch in its own direction and
  // settles, neighbours turning against each other like the plates of an astrolabe.
  let notch = (TAU / 32) * (0.4 + motion * 1.2);
  // In a loop, all its clicks together turn each ring by whole steps of its eightfold symmetry, so it ends as it began.
  if (frame.preset.loop && travel.kicks > 0) notch = ((TAU / 8) * Math.max(1, Math.round((travel.kicks * notch) / (TAU / 8)))) / travel.kicks;
  const click = travel.count * notch + travel.bounce * notch * 0.35;
  const turn = (period: number) => clock.t * clock.speed(TAU / period) * (0.15 + motion * 0.5) + Math.sign(period) * (click + spin);
  // Each ring breathes with its own part of the spectrum, low in the middle, high at the rim.
  const breathe = (band: number) => 1 + 0.16 * f.mood[band];
  ctx.save();
  ctx.lineJoin = "round";
  // Soft halo of light behind it.
  if (halo) {
    const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.5);
    g.addColorStop(0, rgba(pal.light, (0.18 + 0.2 * f.energy) * env));
    g.addColorStop(1, rgba(pal.light, 0));
    ctx.fillStyle = g;
    ctx.fillRect(cx - R * 1.5, cy - R * 1.5, R * 3, R * 3);
  }

  // Rim: sixteen pointed petals.
  const rim = R * breathe(4);
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = turn(140) + (i / 16) * TAU;
    const inner = rim * 0.86, outer = rim * 1.02;
    const p0x = cx + Math.cos(a) * inner, p0y = cy + Math.sin(a) * inner;
    const p1x = cx + Math.cos(a) * outer * 1.08, p1y = cy + Math.sin(a) * outer * 1.08;
    const side = 0.11;
    ctx.moveTo(p0x, p0y);
    ctx.quadraticCurveTo(cx + Math.cos(a - side) * outer, cy + Math.sin(a - side) * outer, p1x, p1y);
    ctx.quadraticCurveTo(cx + Math.cos(a + side) * outer, cy + Math.sin(a + side) * outer, p0x, p0y);
  }
  ctx.globalAlpha = 0.25 * env;
  ctx.fillStyle = gold;
  ctx.fill();
  ctx.globalAlpha = 1;
  strap(ctx, gold, pal.deep, w, env);
  // The big interlaced stars and squares, turning against each other.
  ctx.beginPath(); ctx.arc(cx, cy, rim * 0.86, 0, TAU); strap(ctx, gold, pal.deep, w * 0.8, env * 0.8);
  ctx.beginPath(); starPath(ctx, cx, cy, R * 0.82 * breathe(3), 16, 6, turn(-110)); strap(ctx, gold, pal.deep, w, env);
  ctx.beginPath(); starPath(ctx, cx, cy, R * 0.64 * breathe(2), 8, 3, turn(80)); strap(ctx, gold, pal.deep, w * 1.1, env);
  ctx.beginPath(); starPath(ctx, cx, cy, R * 0.46 * breathe(1), 8, 2, turn(-60)); strap(ctx, gold, pal.deep, w, env);
  ctx.beginPath(); starPath(ctx, cx, cy, R * 0.28 * breathe(0), 8, 3, turn(45) + Math.PI / 8); strap(ctx, gold, pal.deep, w, env);
  // A small gilded heart.
  ctx.beginPath();
  starPath(ctx, cx, cy, R * 0.11 * breathe(0), 8, 3, turn(30));
  ctx.fillStyle = gold;
  ctx.globalAlpha = env;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.restore();
}

/**
 * An endless zoom into nested rosettes: each level is ZOOM_STEP times the next, new ones open at
 * the centre and the outer ones dissolve past the edges. The main level keeps its halo and sparks.
 */
function drawJourney(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, travel: Travel, zoom: Zoom, R: number, env: number): void {
  const { width: W, height: H } = frame;
  const maxR = Math.hypot(W, H) * 0.75;
  const base = Math.floor(zoom.z);
  for (let k = 4; k >= -3; k--) {
    const Rk = R * Math.pow(ZOOM_STEP, k - zoom.f);
    if (Rk < R * 0.14 || Rk > maxR) continue;
    const fadeIn = clamp((Rk / R - 0.14) / 0.4) ** 1.5, fadeOut = clamp((maxR - Rk) / (maxR * 0.45));
    const a = env * fadeIn * fadeOut;
    if (a < 0.02) continue;
    // Each level keeps its own turn as it passes, so the zoom reads as travelling through them.
    const level = base - k;
    drawRosette(ctx, frame, pal, clock, travel, zoom.cx, zoom.cy, Rk, a, (level % 2) * 0.39, k === 0);
  }
}

/** Gold glints at the star points of the main rosette, flickering with the highs. */
function drawSparks(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, cy: number, R: number, env: number): void {
  const highs = drive(frame).highs;
  if (highs < 0.08) return;
  const tick = Math.floor(frame.t * 9);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.6), 1);
  for (let i = 0; i < 24; i++) {
    const rand = prng(i * 131 + tick * 7);
    const flick = rand();
    if (flick > highs * 1.3) continue;
    const a = (i / 24) * TAU + frame.features.flow * 0.1;
    const rr = R * (0.6 + 0.5 * rand());
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr, s = R * (0.02 + 0.03 * rand()) * highs;
    ctx.globalAlpha = env * (0.5 + 0.5 * rand());
    ctx.beginPath();
    ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.2, y - s * 0.2); ctx.lineTo(x + s, y); ctx.lineTo(x + s * 0.2, y + s * 0.2);
    ctx.lineTo(x, y + s); ctx.lineTo(x - s * 0.2, y + s * 0.2); ctx.lineTo(x - s, y); ctx.lineTo(x - s * 0.2, y - s * 0.2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Small stars bloom outward from the rosette on each of the last few kicks. */
function drawBlooms(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, cy: number, R: number, env: number, count: number): void {
  const amount = Number(frame.params.blooms ?? 0.6);
  if (amount <= 0) return;
  const life = 1.8;
  const gold = goldGradient(ctx, pal, cx, cy, R * 1.8);
  ctx.save();
  recentKicks(frame, life).slice(0, 3).forEach((k, j) => {
    const p = k.age / life;
    const r = R * (1.08 + 0.55 * ease(p));
    const n = 8;
    const rot = Math.round(count - j) * 0.4;
    ctx.globalAlpha = (1 - p) * amount * env * (0.35 + 0.65 * k.strength);
    ctx.fillStyle = gold;
    for (let i = 0; i < n; i++) {
      const a = rot + (i / n) * TAU;
      ctx.beginPath();
      starPath(ctx, cx + Math.cos(a) * r, cy + Math.sin(a) * r, R * 0.05 * (1 - p * 0.4), 8, 3, a);
      ctx.fill();
    }
  });
  ctx.restore();
}

/* ---------- lyrics in a cartouche ---------- */

function lyricFont(text: string, size: number, backing: boolean): string {
  return ARABIC.test(text) ? `${backing ? 400 : 700} ${Math.round(size * 1.05)}px ${NASKH}` : `${backing ? "italic 400" : "600"} ${size}px ${LATIN}`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = row ? `${row} ${w}` : w;
    if (row && ctx.measureText(next).width > width) { rows.push(row); row = w; } else row = next;
  }
  if (row) rows.push(row);
  return rows;
}

function cartouche(ctx: CanvasRenderingContext2D, cx: number, cy: number, w: number, h: number): void {
  const tip = h * 0.5;
  ctx.beginPath();
  ctx.moveTo(cx - w / 2 - tip, cy);
  ctx.lineTo(cx - w / 2, cy - h / 2);
  ctx.lineTo(cx + w / 2, cy - h / 2);
  ctx.lineTo(cx + w / 2 + tip, cy);
  ctx.lineTo(cx + w / 2, cy + h / 2);
  ctx.lineTo(cx - w / 2, cy + h / 2);
  ctx.closePath();
}

function drawLine(
  ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, text: string, start: number, end: number,
  cx: number, cy: number, maxW: number, size: number, alpha: number, scale: number,
): void {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round(size * (backing ? 0.78 : 1));
  const rtl = ARABIC.test(shown);
  ctx.font = lyricFont(shown, px, backing);
  const rows = wrap(ctx, shown, maxW);
  const lineH = px * (rtl ? 1.55 : 1.25);
  const textW = Math.max(...rows.map((r) => ctx.measureText(r).width));
  const boxW = textW + px * 1.2, boxH = rows.length * lineH + px * 0.7;
  // The frame, in a double gold line, with a star at each tip.
  const gold = goldGradient(ctx, pal, cx, cy, boxW / 2);
  ctx.save();
  ctx.globalAlpha = alpha;
  cartouche(ctx, cx, cy, boxW, boxH);
  // Solid enough that the journey passing behind never competes with the words.
  ctx.fillStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.35), 0.93);
  ctx.fill();
  ctx.strokeStyle = gold;
  ctx.lineWidth = Math.max(1.5, 2.4 * scale);
  ctx.stroke();
  cartouche(ctx, cx, cy, boxW - px * 0.3, boxH - px * 0.3);
  ctx.lineWidth = Math.max(1, 1 * scale);
  ctx.globalAlpha = alpha * 0.6;
  ctx.stroke();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = gold;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    starPath(ctx, cx + side * (boxW / 2 + boxH * 0.5 + px * 0.35), cy, px * 0.22, 8, 3, Math.PI / 8);
    ctx.fill();
  }
  // The words draw in like ink as they are sung: left to right, or right to left for Arabic.
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.08 + 0.8));
  const progress = clamp((frame.t - start) / sung);
  const total = rows.reduce((n, r) => n + r.length, 0);
  let done = progress * total;
  ctx.font = lyricFont(shown, px, backing);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  rows.forEach((row, i) => {
    const y = cy - ((rows.length - 1) / 2 - i) * lineH;
    const w = ctx.measureText(row).width;
    const share = clamp(done / row.length);
    done = Math.max(0, done - row.length);
    ctx.fillStyle = rgba(mixRGB([250, 240, 220], pal.light, 0.25), 0.22);
    ctx.fillText(row, cx, y);
    if (share <= 0) return;
    ctx.save();
    ctx.beginPath();
    const reveal = w * share;
    const left = cx - w / 2;
    if (rtl) ctx.rect(left + w - reveal - 2, y - px, reveal + 4, px * 2);
    else ctx.rect(left - 2, y - px, reveal + 4, px * 2);
    ctx.clip();
    ctx.fillStyle = rgba(mixRGB([255, 246, 228], pal.light, 0.2), 1);
    ctx.shadowColor = rgba(pal.light, 0.6);
    ctx.shadowBlur = 16 * scale;
    ctx.fillText(row, cx, y);
    ctx.restore();
  });
  ctx.restore();
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, cy: number, maxW: number, scale: number, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 52 : 58) * scale;
  const since = frame.t - lyric.start;
  if (lyric.prev && since < 0.5) {
    const out = ease(clamp(since / 0.45));
    drawLine(ctx, frame, pal, lyric.prev, lyric.start - 10, lyric.start - 9, cx, cy - size * 0.4 * out, maxW, size, alpha * (1 - out), scale);
  }
  const inn = ease(clamp((since - (lyric.prev ? 0.2 : 0)) / 0.45));
  drawLine(ctx, frame, pal, lyric.text, lyric.start, lyric.end, cx, cy + size * 0.3 * (1 - inn), maxW, size, alpha * inn, scale);
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, x: number, y: number, scale: number, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const size = Math.round(30 * scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.92;
  ctx.textAlign = "center";
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 250, 235], 0.4), 1);
  ctx.letterSpacing = `${Math.round(size * 0.3)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), x, y);
  ctx.restore();
}

export const andalus: Style = {
  id: "andalus",
  name: "Andalus",
  description: "A journey through gold arabesque: each kick drum carries you deeper and clicks the rosette's rings round like an astrolabe, light through a carved screen swells with the bass, and lyrics are drawn in a gilded frame.",
  usesArt: false,
  params: [
    ...paletteParams(1),
    { key: "glow", label: "Light", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "motion", label: "Turning", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "zoom", label: "Journey speed", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "blooms", label: "Kick blooms", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.4 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, 1);
    const env = envelope(frame);
    const clock = musicClock(frame);
    const { width: W, height: H, safeArea: s } = frame;
    const wide = W > H;
    const scale = wide ? H / 1080 : W / 1080;
    const R = wide ? H * 0.3 : W * (frame.hasLyrics ? 0.36 : 0.4);
    const cx = wide ? W * 0.3 : W / 2;
    const cy = wide ? H * 0.5 : s.y + s.h * (frame.hasLyrics ? 0.33 : 0.42);
    const grow = 0.85 + 0.15 * env.intro;
    // How far into the journey: on the music clock, faster when the song is; a loop travels exactly two levels.
    // The journey drifts on the music clock, and each kick carries it a step deeper with a little spring;
    // a loop travels exactly two levels.
    const speed = Number(frame.params.zoom ?? 0.5);
    const travel = kickTravel(frame);
    const step = 0.07 * (0.3 + speed * 1.4);
    const z = frame.preset.loop
      ? travel.total > 0 ? 2 * (0.4 * (frame.local / frame.duration) + 0.6 * (travel.weighted / travel.total)) + 0.012 * travel.bounce : (frame.local / frame.duration) * 2
      : frame.features.flow * 0.04 * (0.3 + speed * 1.4) + travel.weighted * step + 0.03 * travel.bounce * (0.3 + speed);
    const zoom: Zoom = { z, f: z - Math.floor(z), cx, cy };
    ctx.save();
    drawScreen(ctx, frame, pal, clock, env.intro, zoom);
    drawBlooms(ctx, frame, pal, cx, cy, R * grow, env.intro, travel.count);
    drawJourney(ctx, frame, pal, clock, travel, zoom, R * grow, env.intro);
    drawSparks(ctx, frame, pal, cx, cy, R * grow, env.intro);
    if (frame.preset.text && frame.params.showText !== false) drawTitle(ctx, frame, pal, wide ? W * 0.68 : W / 2, wide ? H * 0.3 : s.y - 30 * scale, scale, env.text);
    if (wide) drawLyrics(ctx, frame, pal, W * 0.68, H * 0.52, W * 0.42, scale, env.text);
    else drawLyrics(ctx, frame, pal, W / 2, cy + R * 1.42 + 60 * scale, W * 0.66, scale, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
