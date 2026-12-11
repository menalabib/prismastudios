import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, TAU, clamp, drive, musicClock, displayFont, drawFinish, envelope, isBacking, prng, wave, type Clock } from "./common";
import { PRISMA_PALETTE, blurredOf, mixRGB, paletteOf, rgba, type Palette, type RGB, sizedOf } from "./palette";

const SERIF = `"Hoefler Text", Baskerville, Georgia, serif`;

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
    const size = Math.round(H * 0.52);
    const card = hasCover ? { x: Math.round(W * 0.14), y: Math.round((H - size) / 2), w: size, h: size } : null;
    const x = card ? card.x + card.w + Math.round(W * 0.07) : W / 2;
    return {
      card,
      lyrics: { x, y: Math.round(H * 0.54), width: card ? s.x + s.w - x : W * 0.7, align: card ? "left" : "center" },
      title: { x, y: card ? card.y + Math.round(40 * scale) : Math.round(H * 0.22), align: card ? "left" : "center" },
      scale,
    };
  }
  const scale = W / 1080;
  const size = Math.round(W * (frame.hasLyrics ? 0.56 : 0.64));
  const card = hasCover ? { x: Math.round((W - size) / 2), y: s.y + Math.round(60 * scale), w: size, h: size } : null;
  const below = card ? card.y + card.h : s.y + s.h * 0.3;
  return {
    card,
    lyrics: { x: W / 2, y: Math.round(below + 200 * scale), width: W * 0.78, align: "center" },
    title: { x: W / 2, y: Math.round(s.y - 30 * scale), align: "center" },
    scale,
  };
}

/* ---------- the plant ---------- */

interface Point { x: number; y: number; birth: number; depth: number }
interface Leaf { at: number; side: number; size: number; birth: number }
interface Flower { size: number; birth: number; colour: number; threshold: number; turn: number }
interface Branch { pts: Point[]; width: number; leaves: Leaf[]; flower: Flower | null; depth: number }

const plants = new Map<string, Branch[]>();

/** Grows a branch by a seeded random walk, with side branches, leaves and perhaps a flower at its tip. Units are frame widths. */
function growBranch(rand: () => number, out: Branch[], x: number, y: number, angle: number, length: number, depth: number, birth0: number, curl: number): void {
  const steps = 16;
  const seg = length / steps;
  const span = 0.32 - depth * 0.05;
  const pts: Point[] = [];
  const leaves: Leaf[] = [];
  for (let i = 0; i <= steps; i++) {
    pts.push({ x, y, birth: birth0 + (i / steps) * span, depth: depth + i / steps });
    angle += (rand() - 0.5) * 0.3 + curl;
    x += Math.cos(angle) * seg;
    y += Math.sin(angle) * seg;
    if (i > 0 && i < steps) leaves.push({ at: i, side: i % 2 === 0 ? 1 : -1, size: (0.034 + rand() * 0.026) * (1 - depth * 0.2), birth: birth0 + (i / steps) * span + 0.02 });
    if (depth < 2 && (i === 6 || i === 11) && rand() < 0.85) {
      const side = rand() < 0.5 ? -1 : 1;
      growBranch(rand, out, x, y, angle + side * (0.6 + rand() * 0.5), length * (0.5 + rand() * 0.2), depth + 1, birth0 + (i / steps) * span, -curl * 0.6 + side * 0.02);
    }
  }
  const flower = depth >= 1 || rand() < 0.5
    ? { size: 0.04 + rand() * 0.025, birth: birth0 + span + 0.03, colour: Math.floor(rand() * 4), threshold: 0.25 + rand() * 0.45, turn: rand() * TAU }
    : null;
  out.push({ pts, width: 0.011 * (1 - depth * 0.3), leaves, flower, depth });
}

function plantFor(W: number, H: number): Branch[] {
  const key = `${W}x${H}`;
  const hit = plants.get(key);
  if (hit) return hit;
  const rand = prng(4242);
  const out: Branch[] = [];
  const h = H / W; // frame height in frame widths
  const vertical = H > W;
  // Vines start at the edges and climb inward, framing the middle.
  // Each root: start x, y, heading, length, curl (positive bends clockwise). They climb the edges and lean in.
  const roots: [number, number, number, number, number][] = vertical
    ? [
      [-0.03, h * 0.98, -1.42, 0.8, 0.012], [1.03, h * 0.96, -1.72, 0.78, -0.012],
      [-0.03, h * 0.6, -0.95, 0.42, 0.02], [1.03, h * 0.56, Math.PI + 0.95, 0.42, -0.02],
      [-0.03, h * 0.12, 0.45, 0.4, 0.015], [1.03, h * 0.08, Math.PI - 0.45, 0.4, -0.015],
    ]
    : [
      [0.02, h * 1.03, -1.35, 0.6, 0.02], [0.98, h * 1.03, -1.8, 0.55, -0.02],
      [-0.02, h * 0.08, 0.25, 0.4, 0.015], [1.02, h * 0.05, Math.PI - 0.25, 0.38, -0.015],
    ];
  roots.forEach(([x, y, a, len, curl], i) => growBranch(rand, out, x, y, a, len, 0, i * 0.04, curl));
  plants.set(key, out);
  return out;
}

function leafColour(pal: Palette, i: number): RGB {
  // Greens tinted toward the art's own colours, so an autumn cover grows autumn leaves.
  const greens: RGB[] = [[74, 112, 58], [96, 132, 70], [58, 92, 52]];
  return mixRGB(greens[i % greens.length], pal.accents[i % pal.accents.length], 0.42);
}

function drawPlant(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, growth: number, env: number): void {
  const { width: W, features: f } = frame;
  const motion = Number(frame.params.motion ?? 0.5);
  const bloomAmount = Number(frame.params.flowers ?? 0.7);
  const plant = plantFor(frame.width, frame.height);
  // Positions are in frame widths; sizes follow the shorter side, so wide frames don't get giant leaves.
  const U = Math.min(frame.width, frame.height);
  const flutter = 0.15 + 0.6 * (f.mood[4] + f.mood[5]) / 2;
  const stem = mixRGB([46, 62, 36], pal.deep, 0.35);
  const sway = (p: Point) => {
    const k = p.depth * 0.006 * motion * (0.6 + 1.2 * drive(frame).bass);
    return { x: (p.x + k * Math.sin(clock.t * clock.speed(0.7) + p.y * 6)) * W, y: (p.y + k * 0.5 * Math.cos(clock.t * clock.speed(0.55) + p.x * 5)) * W };
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const b of plant) {
    const visible = b.pts.filter((p) => p.birth <= growth);
    if (visible.length < 2) continue;
    // The stem, tapering toward its growing tip.
    for (let i = 1; i < visible.length; i++) {
      const a = sway(visible[i - 1]), c = sway(visible[i]);
      ctx.strokeStyle = rgba(stem, 0.92 * env);
      ctx.lineWidth = Math.max(1, b.width * U * (1 - (i / b.pts.length) * 0.7));
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
    }
    for (const [n, leaf] of b.leaves.entries()) {
      const open = clamp((growth - leaf.birth) / 0.06);
      if (open <= 0) continue;
      const p = b.pts[leaf.at], q = b.pts[Math.min(b.pts.length - 1, leaf.at + 1)];
      const pos = sway(p);
      const dir = Math.atan2(q.y - p.y, q.x - p.x);
      const ang = dir + leaf.side * (0.9 + 0.15 * Math.sin(clock.t * clock.speed(2.4 + n * 0.3) + n) * flutter * motion);
      const len = leaf.size * U * ease(open);
      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(ang);
      const g = ctx.createLinearGradient(0, 0, len, 0);
      const c = leafColour(pal, n + b.depth);
      g.addColorStop(0, rgba(mixRGB(c, [0, 0, 0], 0.25), 0.95 * env));
      g.addColorStop(1, rgba(mixRGB(c, pal.light, 0.25), 0.95 * env));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(len * 0.45, -len * 0.42, len, 0);
      ctx.quadraticCurveTo(len * 0.45, len * 0.42, 0, 0);
      ctx.fill();
      ctx.strokeStyle = rgba(mixRGB(c, [255, 255, 255], 0.3), 0.35 * env);
      ctx.lineWidth = Math.max(0.6, len * 0.03);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(len * 0.9, 0);
      ctx.stroke();
      ctx.restore();
    }
    if (b.flower && visible.length === b.pts.length) {
      const fl = b.flower;
      const grown = clamp((growth - fl.birth) / 0.05);
      if (grown > 0) {
        // Flowers open as the song builds and close softly in quiet passages.
        const open = clamp(0.25 + (f.energy - fl.threshold) * 3 + 0.25 * f.mood[2]) * bloomAmount;
        drawFlower(ctx, frame, pal, sway(b.pts[b.pts.length - 1]), fl, grown, open, clock, env);
      }
    }
  }
  ctx.restore();
}

function drawFlower(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, at: { x: number; y: number }, fl: Flower, grown: number, open: number, clock: Clock, env: number): void {
  const r = fl.size * Math.min(frame.width, frame.height) * ease(grown);
  const colour = mixRGB(pal.accents[fl.colour % pal.accents.length], [255, 255, 255], 0.12);
  const petals = 6;
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(fl.turn + 0.08 * wave(clock, 11, fl.turn));
  // A soft glow behind, brighter when open.
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2.2);
  glow.addColorStop(0, rgba(mixRGB(colour, pal.light, 0.4), 0.3 * open * env));
  glow.addColorStop(1, rgba(colour, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(-r * 2.2, -r * 2.2, r * 4.4, r * 4.4);
  const spread = 0.35 + 0.65 * open;
  for (let i = 0; i < petals; i++) {
    ctx.save();
    ctx.rotate((i / petals) * TAU);
    const len = r * (0.55 + 0.45 * spread);
    const wid = r * 0.42 * spread;
    const g = ctx.createLinearGradient(0, 0, len, 0);
    g.addColorStop(0, rgba(mixRGB(colour, [0, 0, 0], 0.2), 0.95 * env));
    g.addColorStop(1, rgba(mixRGB(colour, [255, 255, 255], 0.25), 0.95 * env));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.35, -wid, len * 0.9, -wid * 0.7, len, 0);
    ctx.bezierCurveTo(len * 0.9, wid * 0.7, len * 0.35, wid, 0, 0);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 230, 160], 0.5), env);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.18, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/* ---------- petals and light ---------- */

interface Petal { x: number; y: number; fall: number; drift: number; size: number; spin: number; colour: number; phase: number }

const PETALS: Petal[] = (() => {
  const rand = prng(515);
  return Array.from({ length: 42 }, () => ({ x: rand(), y: rand(), fall: 0.03 + rand() * 0.05, drift: 0.02 + rand() * 0.04, size: 0.006 + rand() * 0.008, spin: 0.6 + rand() * 1.4, colour: Math.floor(rand() * 4), phase: rand() * TAU }));
})();

function drawPetals(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const amount = Number(frame.params.petals ?? 0.6);
  if (amount <= 0) return;
  const { width: W, height: H, features: f } = frame;
  PETALS.forEach((p, i) => {
    // More petals drift down as the song builds.
    if (i / PETALS.length > 0.2 + 0.8 * f.energy) return;
    const fall = clock.speed(TAU * p.fall) / TAU;
    const y = (((p.y + clock.t * fall) % 1) + 1) % 1;
    const x = p.x + p.drift * Math.sin(clock.t * clock.speed(0.6) + p.phase);
    const c = mixRGB(pal.accents[p.colour % pal.accents.length], [255, 255, 255], 0.15);
    ctx.save();
    ctx.translate(x * W, y * H);
    ctx.rotate(clock.t * clock.speed(p.spin) + p.phase);
    ctx.scale(1, 0.4 + 0.6 * Math.abs(Math.sin(clock.t * clock.speed(p.spin * 1.3) + p.phase)));
    ctx.fillStyle = rgba(c, 0.8 * amount * env);
    ctx.beginPath();
    ctx.ellipse(0, 0, p.size * W, p.size * W * 0.55, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  });
}

function drawGarden(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, clock: Clock, env: number): void {
  const { width: W, height: H, features: f } = frame;
  const glow = Number(frame.params.glow ?? 0.7);
  ctx.fillStyle = rgba(mixRGB(pal.deep, [10, 14, 10], 0.3), 1);
  ctx.fillRect(0, 0, W, H);
  if (frame.cover && frame.params.showCover !== false) {
    const art = blurredOf(frame.cover) as CanvasImageSource;
    const big = Math.max(W, H) * 1.5;
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.translate(W / 2, H / 2);
    ctx.rotate(clock.t * clock.speed(TAU / 150));
    ctx.drawImage(art, -big / 2, -big / 2, big, big);
    ctx.restore();
  }
  // Soft daylight from above, warmer as the song lifts.
  const sun = ctx.createRadialGradient(W * 0.5, -H * 0.1, 0, W * 0.5, -H * 0.1, H * 1.1);
  sun.addColorStop(0, rgba(mixRGB(pal.light, [255, 240, 210], 0.5), (0.24 + 0.16 * f.energy) * glow * env));
  sun.addColorStop(1, rgba(pal.light, 0));
  ctx.globalCompositeOperation = "screen";
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = `rgba(0,0,0,${0.32 - 0.12 * f.energy})`;
  ctx.fillRect(0, 0, W, H);
}

function drawCard(ctx: CanvasRenderingContext2D, frame: Frame, card: Rect, clock: Clock, env: { intro: number; outro: number }): void {
  const motion = Number(frame.params.motion ?? 0.5);
  const y = card.y + card.h * 0.01 * motion * wave(clock, 16, 0.4) + (1 - env.intro) * card.h * 0.04;
  ctx.save();
  ctx.globalAlpha = env.intro * env.outro;
  ctx.shadowColor = "rgba(0,0,0,0.5)";
  ctx.shadowBlur = card.w * 0.1;
  ctx.shadowOffsetY = card.h * 0.04;
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.roundRect(card.x, y, card.w, card.h, card.w * 0.025);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  ctx.drawImage(sizedOf(frame.cover!, card.w * 1.5), card.x, y, card.w, card.h);
  ctx.restore();
}

/* ---------- lyrics ---------- */

function serif(text: string, size: number, backing: boolean): string {
  if (ARABIC.test(text)) return `600 ${size}px "${ARABIC_FONT}", ${SERIF}`;
  return `${backing ? "italic 400" : "italic 600"} ${size}px ${SERIF}`;
}

interface Glyph { ch: string; x: number; y: number; word: number }

function layoutGlyphs(ctx: CanvasRenderingContext2D, text: string, L: Layout, px: number): { glyphs: Glyph[]; words: string[]; rtl: boolean } {
  const rtl = ARABIC.test(text);
  const words = text.split(/\s+/).filter(Boolean);
  const space = ctx.measureText(" ").width;
  const rows: { words: number[]; width: number }[] = [];
  let row = { words: [] as number[], width: 0 };
  words.forEach((w, i) => {
    const ww = ctx.measureText(w).width;
    if (row.words.length && row.width + space + ww > L.lyrics.width) { rows.push(row); row = { words: [], width: 0 }; }
    row.width += (row.words.length ? space : 0) + ww;
    row.words.push(i);
  });
  if (row.words.length) rows.push(row);
  const lineH = px * (rtl ? 1.5 : 1.22);
  const glyphs: Glyph[] = [];
  rows.forEach((r, ri) => {
    let x = L.lyrics.align === "center" ? L.lyrics.x - r.width / 2 : L.lyrics.x;
    const order = rtl ? [...r.words].reverse() : r.words;
    for (const wi of order) {
      const w = words[wi];
      // Arabic stays whole per word so its letters join; Latin words split into letters so they can fall.
      if (rtl) {
        glyphs.push({ ch: w, x, y: L.lyrics.y + ri * lineH, word: wi });
        x += ctx.measureText(w).width + space;
        continue;
      }
      for (const ch of w) {
        glyphs.push({ ch, x, y: L.lyrics.y + ri * lineH, word: wi });
        x += ctx.measureText(ch).width;
      }
      x += space;
    }
  });
  return { glyphs, words, rtl };
}

function drawBloomLine(
  ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, text: string, start: number, end: number,
  fallen: number, alpha: number,
): void {
  const backing = isBacking(text);
  const shown = backing ? text.trim().slice(1, -1) : text;
  const px = Math.round((frame.width > frame.height ? 64 : 70) * L.scale * (backing ? 0.75 : 1));
  ctx.font = serif(shown, px, backing);
  const { glyphs, words } = layoutGlyphs(ctx, shown, L, px);
  const total = words.reduce((n, w) => n + w.length + 1.5, 0);
  const sung = Math.max(0.6, Math.min((end - start) * 0.9, shown.length * 0.09 + 0.8));
  const starts: number[] = [];
  let at = start;
  words.forEach((w) => { starts.push(at); at += ((w.length + 1.5) / total) * sung; });
  const ink = mixRGB([255, 250, 240], pal.light, 0.15);
  const rand = prng(shown.length * 31 + px);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const g of glyphs) {
    const born = clamp((frame.t - starts[g.word] + 0.05) / 0.35);
    const grow = ease(born);
    // Falling like a petal once the line is over: a drift, a turn, a fade.
    const delay = rand() * 0.35;
    const fall = clamp((fallen - delay) / 0.65);
    const fx = g.x + fall * px * (0.4 + rand()) * (rand() < 0.5 ? -1 : 1);
    const fy = g.y + fall * px * (1.2 + fall * (3 + rand() * 2));
    const a = alpha * (0.12 + 0.88 * grow) * (1 - fall) * (backing ? 0.8 : 1);
    if (a < 0.01) continue;
    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(fall * (rand() - 0.5) * 2.4);
    const s = 0.9 + 0.1 * grow;
    ctx.scale(s, s);
    ctx.globalAlpha = a;
    ctx.fillStyle = rgba(ink, 1);
    ctx.shadowColor = born < 1 ? rgba(pal.light, 0.8) : "rgba(0,0,0,0.35)";
    ctx.shadowBlur = (born < 1 ? 22 : 10) * L.scale;
    ctx.fillText(g.ch, 0, 0);
    ctx.restore();
  }
}

function drawLyrics(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const since = frame.t - lyric.start;
  ctx.save();
  // A pool of shade behind the words, so leaves never compete with them.
  const cx = L.lyrics.align === "center" ? L.lyrics.x : L.lyrics.x + L.lyrics.width * 0.4;
  const rx = L.lyrics.width * 0.62, ry = 110 * L.scale;
  const shade = ctx.createRadialGradient(cx, L.lyrics.y - 20 * L.scale, 0, cx, L.lyrics.y - 20 * L.scale, rx);
  shade.addColorStop(0, `rgba(0,0,0,${0.42 * alpha})`);
  shade.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shade;
  ctx.save();
  ctx.translate(0, L.lyrics.y - 20 * L.scale);
  ctx.scale(1, ry / rx);
  ctx.translate(0, -(L.lyrics.y - 20 * L.scale));
  ctx.fillRect(cx - rx, L.lyrics.y - 20 * L.scale - rx, rx * 2, rx * 2);
  ctx.restore();
  // The old line falls away first; the new one grows in once it has cleared.
  if (lyric.prev && since < 0.9) drawBloomLine(ctx, frame, L, pal, lyric.prev, lyric.start - 10, lyric.start - 9, clamp(since / 0.8), alpha);
  const wait = lyric.prev ? 0.3 : 0;
  drawBloomLine(ctx, frame, L, pal, lyric.text, lyric.start + wait, lyric.end, 0, alpha * clamp((since - wait) / 0.3));
  ctx.restore();
}

function drawTitle(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, pal: Palette, alpha: number): void {
  if (!frame.title && !frame.artist) return;
  const size = Math.round(30 * L.scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.9;
  ctx.textAlign = L.title.align;
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 250, 240], 0.65), 1);
  ctx.shadowColor = "rgba(0,0,0,0.4)";
  ctx.shadowBlur = 10 * L.scale;
  ctx.letterSpacing = `${Math.round(size * 0.3)}px`;
  ctx.font = displayFont(frame.title, 700, size);
  ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), L.title.x, L.title.y);
  ctx.restore();
}

export const bloom: Style = {
  id: "bloom",
  name: "Bloom",
  description: "A garden growing around your art over the song: vines and leaves in the cover's colours, flowers that open with the chorus, drifting petals, and lyrics that grow in and fall like petals.",
  usesArt: true,
  params: [
    { key: "glow", label: "Light", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "flowers", label: "Flowers", kind: "range", min: 0, max: 1, step: 0.05, default: 0.7 },
    { key: "petals", label: "Petals", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "motion", label: "Breeze", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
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
    // The garden grows across the video; a loop shows it fully grown.
    const growth = frame.preset.loop ? 1 : 0.18 + 0.82 * ease(clamp(frame.local / Math.max(1, frame.duration)));
    ctx.save();
    drawGarden(ctx, frame, pal, clock, env.intro);
    // The garden grows around the art, behind it, so the cover stays clear.
    drawPlant(ctx, frame, pal, clock, growth, env.intro);
    if (L.card) drawCard(ctx, frame, L.card, clock, env);
    drawPetals(ctx, frame, pal, clock, env.intro);
    if (showText) drawTitle(ctx, frame, L, pal, env.text);
    drawLyrics(ctx, frame, L, pal, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
