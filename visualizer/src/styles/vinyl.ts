import { ARABIC_FONT, DISPLAY_FONT, SPECTRUM, ease } from "../brand";
import type { ActiveLyric, Frame, Style } from "../types";
import { ARABIC, TAU, clamp, clockFor, drawFinish, envelope, isBacking, musicClock, prng, wave, type Clock } from "./common";
import { PRISMA_PALETTE, blurredOf, makeCanvas, mixRGB, paletteOf, rgba, type Palette, type RGB, sizedOf } from "./palette";

const TYPE_FONT = `"American Typewriter", "Courier New", Courier, monospace`;
const LABEL_RATIO = 0.34; // label radius over record radius, as on a 12-inch LP

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- layout ---------- */

interface Layout {
  sleeve: { cx: number; cy: number; size: number };
  disc: { dx: number; r: number }; // centre offset from the sleeve centre when fully out, and radius
  notes: { x: number; y: number; width: number; header: number };
  scale: number;
}

function layout(frame: Frame, showText: boolean): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const size = Math.round(H * 0.6);
    const cx = Math.round(W * 0.25), cy = Math.round(H * 0.48);
    const r = size * 0.48;
    const notesX = Math.round(cx + size * 0.52 + r + W * 0.045);
    return {
      sleeve: { cx, cy, size }, disc: { dx: size * 0.52, r },
      notes: { x: notesX, y: Math.round(H * 0.56), width: s.x + s.w - notesX, header: Math.round(H * 0.36) },
      scale,
    };
  }
  const scale = W / 1080;
  const words = frame.hasLyrics || showText;
  const size = Math.round(W * (frame.hasLyrics ? 0.6 : words ? 0.66 : 0.7));
  const cx = Math.round(W * 0.4);
  const cy = frame.hasLyrics ? s.y + size / 2 + 20 * scale : Math.round(s.y + s.h * 0.42);
  const r = size * 0.48;
  const below = cy + size / 2;
  return {
    sleeve: { cx, cy, size }, disc: { dx: size * 0.52, r },
    notes: { x: Math.round(W * 0.11), y: Math.round(below + 360 * scale), width: Math.round(W * 0.78), header: Math.round(below + 120 * scale) },
    scale,
  };
}

/* ---------- room ---------- */

interface Mote { x: number; y: number; z: number; drift: number; phase: number }

const MOTES: Mote[] = (() => {
  const rand = prng(331);
  return Array.from({ length: 70 }, () => ({ x: rand(), y: rand(), z: 0.3 + rand() * 0.7, drift: 0.004 + rand() * 0.01, phase: rand() * TAU }));
})();

function drawRoom(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  ctx.fillStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.4), 1);
  ctx.fillRect(0, 0, W, H);
  // The art's colours, far in the background and turned down.
  if (frame.cover && frame.params.showCover !== false) {
    const art = blurredOf(frame.cover) as CanvasImageSource;
    const big = Math.max(W, H) * 1.6;
    ctx.save();
    ctx.globalAlpha = 0.3;
    ctx.translate(W / 2, H / 2);
    ctx.rotate(clock.t * clock.speed(TAU / 140));
    ctx.drawImage(art, -big / 2, -big / 2, big, big);
    ctx.restore();
  }
  // A warm lamp above, a little brighter when the song lifts.
  const lamp = mixRGB(pal.light, [255, 214, 160], 0.55);
  const lx = W * 0.58, ly = -H * 0.08;
  const reach = Math.hypot(W, H) * 0.85;
  const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, reach);
  g.addColorStop(0, rgba(lamp, (0.2 + 0.14 * f.energy) * glow * env));
  g.addColorStop(0.5, rgba(lamp, (0.06 + 0.05 * f.energy) * glow * env));
  g.addColorStop(1, rgba(lamp, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Dust drifting through the light.
  const dust = Number(frame.params.dust ?? 0.6);
  if (dust > 0) {
    const air = 0.35 + 0.65 * (f.mood[4] + f.mood[5]) / 2;
    for (const m of MOTES) {
      const fall = clock.speed(TAU * m.drift) / TAU;
      const x = (m.x + 0.02 * Math.sin(clock.t * clock.speed(0.3 + m.z * 0.2) + m.phase) + 1) % 1;
      const y = (((m.y + clock.t * fall) % 1) + 1) % 1;
      const inLight = clamp(1 - Math.hypot(x * W - lx, y * H - ly) / reach);
      const a = (0.1 + 0.6 * inLight) * air * m.z * dust * env;
      const size = (1 + 2.2 * m.z) * frame.width / 1080;
      ctx.fillStyle = rgba(lamp, a);
      ctx.beginPath();
      ctx.arc(x * W, y * H, size, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = "source-over";
  // Fall-off into the corners of the room.
  const v = ctx.createRadialGradient(lx, H * 0.32, Math.min(W, H) * 0.25, lx, H * 0.4, Math.hypot(W, H) * 0.7);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.62)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

/* ---------- record ---------- */

const grooves = new Map<number, Canvas>();

/** The record without its label, drawn once per size: grooves, track gaps, and a few marks that show it turning. */
function grooveTexture(r: number): Canvas {
  const key = Math.round(r);
  const cached = grooves.get(key);
  if (cached) return cached;
  const size = key * 2 + 4;
  const c = makeCanvas(size, size);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  const o = size / 2;
  const base = g.createRadialGradient(o, o, key * LABEL_RATIO, o, o, key);
  base.addColorStop(0, "#151517");
  base.addColorStop(0.6, "#0c0c0d");
  base.addColorStop(1, "#070708");
  g.fillStyle = base;
  g.beginPath();
  g.arc(o, o, key, 0, TAU);
  g.fill();
  const rand = prng(key);
  const inner = key * (LABEL_RATIO + 0.04), outer = key * 0.97;
  const gaps = [0.22, 0.43, 0.61, 0.8].map((k) => inner + (outer - inner) * k);
  for (let rr = inner; rr < outer; rr += Math.max(1, key / 260)) {
    const nearGap = gaps.some((gp) => Math.abs(rr - gp) < key * 0.006);
    g.strokeStyle = `rgba(255,255,255,${nearGap ? 0.005 : 0.015 + rand() * 0.035})`;
    g.lineWidth = 0.6;
    g.beginPath();
    g.arc(o, o, rr, 0, TAU);
    g.stroke();
  }
  // The glossy lead-in at the edge.
  g.strokeStyle = "rgba(255,255,255,0.08)";
  g.lineWidth = key * 0.012;
  g.beginPath();
  g.arc(o, o, key * 0.985, 0, TAU);
  g.stroke();
  // A handful of fixed specks and a faint scuff, so the turn is visible.
  for (let i = 0; i < 26; i++) {
    const a = rand() * TAU, rr = inner + rand() * (outer - inner);
    g.fillStyle = `rgba(255,255,255,${0.12 + rand() * 0.2})`;
    g.beginPath();
    g.arc(o + Math.cos(a) * rr, o + Math.sin(a) * rr, 0.6 + rand() * 1.2, 0, TAU);
    g.fill();
  }
  g.strokeStyle = "rgba(255,255,255,0.05)";
  g.lineWidth = 1;
  g.beginPath();
  g.arc(o, o, inner + (outer - inner) * 0.7, 0.4, 1.1);
  g.stroke();
  grooves.set(key, c);
  return c;
}

function drawRecord(
  ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, x: number, y: number, r: number,
): void {
  const f = frame.features;
  const glow = Number(frame.params.glow ?? 0.7);
  const rpm = Number(frame.params.rpm ?? 33);
  const angle = clock.t * clock.speed((TAU * (rpm === 45 ? 45 : 100 / 3)) / 60);
  const labelR = r * LABEL_RATIO;

  // Its shadow on the room.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.6)";
  ctx.shadowBlur = r * 0.18;
  ctx.shadowOffsetY = r * 0.06;
  ctx.fillStyle = "#050506";
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const tex = grooveTexture(r);
  ctx.drawImage(tex as CanvasImageSource, -tex.width / 2, -tex.height / 2);
  // The label: the art, turning with the record.
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, labelR, 0, TAU);
  ctx.clip();
  if (frame.cover && frame.params.showCover !== false) {
    ctx.drawImage(sizedOf(frame.cover, labelR * 3), -labelR, -labelR, labelR * 2, labelR * 2);
  } else {
    const g = ctx.createConicGradient(0, 0, 0);
    SPECTRUM.forEach((c, i) => g.addColorStop(i / SPECTRUM.length, c));
    g.addColorStop(1, SPECTRUM[0]);
    ctx.fillStyle = g;
    ctx.fillRect(-labelR, -labelR, labelR * 2, labelR * 2);
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = r * 0.01;
  ctx.beginPath();
  ctx.arc(0, 0, labelR, 0, TAU);
  ctx.stroke();
  ctx.restore();

  // Lamp light catching the grooves: it stays put while the record turns, and glints with the highs and the beat.
  const flare = Number.isFinite(f.sinceBeat) ? Math.exp(-f.sinceBeat / 0.35) : 0;
  const shine = (0.1 + 0.22 * (f.mood[4] + f.mood[5]) / 2 + 0.12 * flare) * glow;
  const a0 = -0.85 + 0.04 * wave(clock, 9);
  const sheen = ctx.createConicGradient(a0 - 0.5, x, y);
  const tint = mixRGB([255, 255, 255], pal.light, 0.3);
  const stops: [number, number][] = [[0, 0], [0.06, 0.25], [0.08, 1], [0.1, 0.25], [0.17, 0], [0.5, 0], [0.56, 0.2], [0.58, 0.8], [0.6, 0.2], [0.67, 0], [1, 0]];
  stops.forEach(([p, k]) => sheen.addColorStop(p, rgba(tint, shine * k)));
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.98, 0, TAU);
  ctx.arc(x, y, labelR * 1.08, 0, TAU, true);
  ctx.clip("evenodd");
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = sheen;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
  ctx.restore();

  // Spindle.
  ctx.fillStyle = "#d8d8d8";
  ctx.beginPath();
  ctx.arc(x, y, r * 0.018, 0, TAU);
  ctx.fill();
}

/** A soft halo along the record's edge that carries the spectrum, in the art's colours. */
function drawHalo(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, x: number, y: number, r: number, env: number): void {
  const amount = Number(frame.params.halo ?? 0.6);
  if (amount <= 0) return;
  const spec = frame.features.spectrum;
  const n = 160;
  const usable = spec.length * 0.85;
  // Mirrored around the record: bass at the top and bottom, treble at the sides; smoothed into one outline.
  const raw = Array.from({ length: n }, (_, i) => {
    const m = Math.abs((((i / n) * 2 + 0.5) % 2) - 1);
    return spec[Math.min(spec.length - 1, Math.floor(m * usable))];
  });
  const vals = raw.map((_, i) => (raw[(i + n - 2) % n] + 2 * raw[(i + n - 1) % n] + 3 * raw[i] + 2 * raw[(i + 1) % n] + raw[(i + 2) % n]) / 9);
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  ctx.beginPath();
  vals.forEach((v, i) => {
    const a = (i / n) * TAU, rr = r * (1.012 + 0.1 * v ** 1.4);
    if (i === 0) ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    else ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  });
  ctx.closePath();
  ctx.arc(x, y, r * 1.005, 0, TAU, true);
  const g = ctx.createRadialGradient(x, y, r, x, y, r * 1.12);
  g.addColorStop(0, rgba(pal.light, 0.5 * amount * env));
  g.addColorStop(1, rgba(pal.accents[0], 0));
  ctx.fillStyle = g;
  ctx.shadowColor = rgba(pal.light, 0.6 * amount * env);
  ctx.shadowBlur = r * 0.06;
  ctx.fill("evenodd");
  ctx.restore();
}

/* ---------- sleeve ---------- */

function drawSleeve(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, cx: number, cy: number, size: number, turn: number, alpha: number): void {
  const half = size / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.rotate(turn);
  // It casts its shadow onto the record behind it.
  ctx.shadowColor = "rgba(0,0,0,0.65)";
  ctx.shadowBlur = size * 0.08;
  ctx.shadowOffsetX = size * 0.02;
  ctx.shadowOffsetY = size * 0.035;
  ctx.fillStyle = rgba(pal.deep, 1);
  ctx.beginPath();
  ctx.roundRect(-half, -half, size, size, size * 0.008);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  if (frame.cover && frame.params.showCover !== false) {
    ctx.drawImage(sizedOf(frame.cover, size * 1.5), -half, -half, size, size);
  } else {
    const g = ctx.createLinearGradient(-half, -half, half, half);
    g.addColorStop(0, rgba(mixRGB(pal.deep, [40, 30, 60], 0.5), 1));
    g.addColorStop(1, rgba(pal.deep, 1));
    ctx.fillStyle = g;
    ctx.fillRect(-half, -half, size, size);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.font = `700 ${Math.round(size * 0.07)}px "${DISPLAY_FONT}", "${ARABIC_FONT}", sans-serif`;
    ctx.fillText((frame.title || "Side A").toUpperCase(), 0, size * 0.02);
    const line = ctx.createLinearGradient(-size * 0.15, 0, size * 0.15, 0);
    SPECTRUM.forEach((c, i) => line.addColorStop(i / (SPECTRUM.length - 1), c));
    ctx.fillStyle = line;
    ctx.fillRect(-size * 0.15, size * 0.06, size * 0.3, size * 0.006);
  }
  // Printed card stock: a faint ring worn in by the record inside, and softened edges.
  ctx.globalCompositeOperation = "screen";
  ctx.strokeStyle = "rgba(255,255,255,0.07)";
  ctx.lineWidth = size * 0.018;
  ctx.beginPath();
  ctx.arc(size * 0.02, 0, half * 0.94, 0, TAU);
  ctx.stroke();
  ctx.globalCompositeOperation = "multiply";
  const edge = ctx.createRadialGradient(0, 0, half * 0.8, 0, 0, half * 1.42);
  edge.addColorStop(0, "rgba(255,255,255,1)");
  edge.addColorStop(1, "rgba(150,140,130,1)");
  ctx.fillStyle = edge;
  ctx.fillRect(-half, -half, size, size);
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-half + 0.75, -half + 0.75, size - 1.5, size - 1.5);
  ctx.restore();
}

/* ---------- liner notes ---------- */

function typeFont(text: string, size: number): string {
  return ARABIC.test(text) ? `500 ${size}px "${ARABIC_FONT}", ${TYPE_FONT}` : `400 ${size}px ${TYPE_FONT}`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = row ? `${row} ${word}` : word;
    if (row && ctx.measureText(next).width > width) { rows.push(row); row = word; } else row = next;
  }
  if (row) rows.push(row);
  return rows;
}

/** Draws a lyric as typed so far (typed 0..1); returns its height. */
function typeLine(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, ink: RGB, text: string, y: number, size: number, typed: number, alpha: number, caret: boolean,
): number {
  const backing = isBacking(text);
  const px = Math.round(size * (backing ? 0.8 : 1));
  const rtl = ARABIC.test(text);
  ctx.font = typeFont(text, px);
  ctx.textBaseline = "alphabetic";
  ctx.direction = "ltr";
  const rows = wrap(ctx, text, L.notes.width);
  const lineH = px * (rtl ? 1.6 : 1.42);
  const total = rows.reduce((n, r) => n + r.length, 0);
  let budget = Math.floor(typed * total + 1e-6);
  const rand = prng(text.length * 131 + Math.round(size));
  ctx.fillStyle = rgba(ink, 1);
  rows.forEach((row, r) => {
    const ry = y + r * lineH;
    if (rtl) {
      // Arabic is revealed from the right as a whole run, so its letters keep joining.
      const share = clamp(budget / row.length);
      budget = Math.max(0, budget - row.length);
      if (share <= 0) return;
      const w = ctx.measureText(row).width;
      const right = L.notes.x + Math.min(w, L.notes.width);
      ctx.save();
      ctx.beginPath();
      ctx.rect(right - w * share - 2, ry - px * 1.3, w * share + 4, px * 1.9);
      ctx.clip();
      ctx.globalAlpha = alpha * (backing ? 0.7 : 1);
      ctx.textAlign = "right";
      ctx.fillText(row, right, ry);
      ctx.restore();
      return;
    }
    // Latin types out letter by letter, each struck a touch unevenly.
    let x = L.notes.x;
    ctx.textAlign = "left";
    const shown = Math.min(row.length, budget);
    budget -= shown;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      const w = ctx.measureText(ch).width;
      const jitter = (rand() - 0.5) * px * 0.04;
      const strike = 0.82 + rand() * 0.18;
      if (i < shown) {
        ctx.globalAlpha = alpha * strike * (backing ? 0.7 : 1);
        ctx.fillText(ch, x, ry + jitter);
      }
      x += w;
      if (caret && i === shown - 1 && shown < row.length) drawCaret(ctx, frame, x, ry, px, alpha);
    }
    if (caret && shown === row.length && budget === 0 && typed < 1) drawCaret(ctx, frame, x + px * 0.08, ry, px, alpha);
  });
  ctx.globalAlpha = 1;
  return rows.length * lineH;
}

function drawCaret(ctx: CanvasRenderingContext2D, frame: Frame, x: number, y: number, px: number, alpha: number): void {
  if (Math.floor(frame.t * 2.5) % 2) return;
  ctx.save();
  ctx.globalAlpha = alpha * 0.8;
  ctx.fillRect(x, y - px * 0.78, Math.max(2, px * 0.08), px * 0.95);
  ctx.restore();
}

function drawNotes(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number, showText: boolean): void {
  const ink = mixRGB([246, 238, 226], pal.light, 0.12);
  const size = (frame.width > frame.height ? 42 : 52) * L.scale;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 10 * L.scale;
  if (showText && (frame.title || frame.artist)) {
    ctx.globalAlpha = alpha * 0.8;
    ctx.fillStyle = rgba(mixRGB(ink, pal.light, 0.35), 1);
    ctx.font = `400 ${Math.round(size * 0.5)}px ${TYPE_FONT}`;
    ctx.letterSpacing = `${Math.round(size * 0.12)}px`;
    ctx.textAlign = "left";
    const header = ["SIDE A", frame.title.toUpperCase(), frame.artist.toUpperCase()].filter(Boolean).join("  ·  ");
    ctx.fillText(header, L.notes.x, L.notes.header);
    ctx.fillRect(L.notes.x, L.notes.header + size * 0.32, Math.min(L.notes.width, size * 2.4), Math.max(1, 2 * L.scale));
    ctx.letterSpacing = "0px";
  }
  const lyric: ActiveLyric | null = frame.lyric;
  if (lyric) {
    const since = frame.t - lyric.start;
    // Type through most of the sung line, at least a little faster than it is sung.
    const typingTime = Math.max(0.5, Math.min((lyric.end - lyric.start) * 0.85, lyric.text.length * 0.07 + 0.4));
    const typed = clamp(since / typingTime);
    if (lyric.prev) {
      ctx.font = typeFont(lyric.prev, size);
      const prevRows = wrap(ctx, lyric.prev, L.notes.width).length;
      const lift = ease(clamp(since / 0.45));
      const h = prevRows * size * 1.42 + size * 0.5;
      typeLine(ctx, frame, L, ink, lyric.prev, L.notes.y - h * lift, size, 1, alpha * (1 - 0.62 * lift), false);
    }
    typeLine(ctx, frame, L, ink, lyric.text, L.notes.y, size, typed, alpha, true);
  }
  ctx.restore();
}

/* ---------- style ---------- */

export const vinyl: Style = {
  id: "vinyl",
  name: "Side A",
  description: "Your cover as a record sleeve, the record turning beside it under a warm lamp, and lyrics that type out like liner notes.",
  usesArt: true,
  params: [
    { key: "glow", label: "Lamp & shine", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "halo", label: "Spectrum halo", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "motion", label: "Motion", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "dust", label: "Dust", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.55 },
    { key: "rpm", label: "Speed (rpm)", kind: "choice", choices: [33, 45], default: 33 },
    { key: "prismaColours", label: "Prisma colours instead of the cover's", kind: "toggle", default: false },
    { key: "showCover", label: "Show cover", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const hasCover = !!frame.cover && frame.params.showCover !== false;
    const showText = frame.preset.text && frame.params.showText !== false;
    const pal = hasCover && frame.params.prismaColours !== true ? paletteOf(frame.cover!) : PRISMA_PALETTE;
    const L = layout(frame, showText);
    const env = envelope(frame);
    // The record keeps a true 33⅓; the room, the dust and the sleeve move with the music.
    const turntable = clockFor(frame);
    const clock = musicClock(frame);
    const motion = Number(frame.params.motion ?? 0.5);
    // The record slides out of its sleeve as the video begins.
    const out = frame.preset.intro ? ease(clamp((frame.local - 0.3) / 2)) : 1;
    const { cx, cy, size } = L.sleeve;
    const fx = size * 0.01 * motion * wave(clock, 14, 0.3);
    const fy = size * 0.012 * motion * wave(clock, 18, 1.7) + (1 - env.intro) * size * 0.03;
    const turn = 0.012 * motion * wave(clock, 21, 2.2);
    const dx = cx + fx + L.disc.dx * out, dy = cy + fy;
    ctx.save();
    drawRoom(ctx, frame, pal, clock, env.intro);
    ctx.globalAlpha = env.intro;
    drawHalo(ctx, frame, pal, dx, dy, L.disc.r, out * env.intro);
    drawRecord(ctx, frame, pal, turntable, dx, dy, L.disc.r);
    ctx.globalAlpha = 1;
    drawSleeve(ctx, frame, pal, cx + fx, cy + fy, size, turn, env.intro);
    drawNotes(ctx, frame, L, pal, env.text, showText);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
