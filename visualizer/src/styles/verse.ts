import { ease } from "../brand";
import type { Frame, Rect, Style } from "../types";
import { ARABIC, TAU, clamp, clockFor, drawFinish, drive, envelope, isBacking, prng } from "./common";
import { chosenPalette, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

// The lyrics as the picture: every line is set as its own full-frame typographic composition,
// in the manner of Swiss posters and film title sequences. Words land as they're sung.

const CONDENSED = `"Avenir Next Condensed", "Avenir Next", "Helvetica Neue", sans-serif`;
const GEOMETRIC = `Futura, "Avenir Next", sans-serif`;
const SERIF = `Didot, "Bodoni 72", Georgia, serif`;
const MONO = `Menlo, monospace`;
const KUFI = `"Noto Kufi Arabic", "Geeza Pro", sans-serif`;
const PRISMA = 0;
const PAPER: RGB = [241, 236, 226];
const INK: RGB = [16, 14, 18];
const WIPE = 0.28;        // seconds for a new line's composition to sweep over the last
const ENTER = 0.18;       // seconds for a word to land
const BARS_PER_SCENE = 8; // in instrumental passages, how long one composition holds

type Kind = "condensed" | "geometric" | "serif";

/* ---------- type ---------- */

function fontOf(kind: Kind, px: number, text: string): string {
  if (ARABIC.test(text)) return `700 ${Math.round(px * 0.78)}px ${KUFI}`;
  if (kind === "serif") return `italic 400 ${Math.round(px)}px ${SERIF}`;
  if (kind === "geometric") return `700 ${Math.round(px)}px ${GEOMETRIC}`;
  return `800 ${Math.round(px)}px ${CONDENSED}`;
}

/** How a word is written in a kind of type: sans in capitals, serif as sung. */
function cased(kind: Kind, text: string): string {
  return kind === "serif" || ARABIC.test(text) ? text : text.toUpperCase();
}

/** Height of capitals as a share of the type size, for centring words on their visible body. */
function capOf(kind: Kind, text: string): number {
  if (ARABIC.test(text)) return 0.62;
  return kind === "serif" ? 0.66 : kind === "geometric" ? 0.74 : 0.71;
}

function widthAt(ctx: CanvasRenderingContext2D, kind: Kind, text: string, px: number): number {
  ctx.font = fontOf(kind, px, text);
  return ctx.measureText(cased(kind, text)).width;
}

/** The type size at which text is exactly w wide. */
function fit(ctx: CanvasRenderingContext2D, kind: Kind, text: string, w: number): number {
  const at = widthAt(ctx, kind, text, 100);
  return at > 0 ? (100 * w) / at : 100;
}

/* ---------- lines and words ---------- */

interface Word { text: string; start: number }
interface Line { words: Word[]; text: string; start: number; index: number; rtl: boolean; backing: boolean; hero: number; seed: number }

/** A line split into words, each timed by its share of the letters across the sung part of the line. */
function lineOf(text: string, start: number, end: number, index: number): Line {
  const backing = isBacking(text);
  const shown = (backing ? text.trim().slice(1, -1) : text).trim();
  const parts = shown.split(/\s+/).filter(Boolean);
  const sung = Math.max(0.5, Math.min((end - start) * 0.85, shown.length * 0.075 + 0.4));
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  let at = start;
  const words = parts.map((p) => {
    const w = { text: p, start: at };
    at += ((p.length + 1.5) / total) * sung;
    return w;
  });
  // The hero is the line's longest word; the later one wins a tie, as lines tend to land on it.
  let hero = 0;
  words.forEach((w, i) => { if (w.text.replace(/[^\p{L}]/gu, "").length >= words[hero].text.replace(/[^\p{L}]/gu, "").length) hero = i; });
  let seed = index * 7919 + 13;
  for (const ch of shown) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return { words, text: shown, start, index, rtl: ARABIC.test(shown), backing, hero, seed };
}

/** 0..1, how far a word has landed. */
function landed(t: number, w: Word): number {
  return ease(clamp((t - w.start + 0.03) / ENTER));
}

/** Draws one word with its left edge at x on baseline y, wiped in along the reading direction. */
function drawWord(
  ctx: CanvasRenderingContext2D, kind: Kind, text: string, x: number, y: number, px: number, colour: string, p: number,
  rtl: boolean, outline = 0,
): void {
  if (p <= 0) return;
  const shown = cased(kind, text);
  ctx.font = fontOf(kind, px, text);
  const w = ctx.measureText(shown).width;
  ctx.save();
  if (p < 1) {
    const pad = px * 0.3;
    const rw = (w + pad * 2) * p;
    ctx.beginPath();
    ctx.rect(rtl ? x + w + pad - rw : x - pad, y - px * 1.3, rw, px * 1.9);
    ctx.clip();
    ctx.translate(0, (1 - p) * px * 0.22);
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.direction = "ltr";
  if (outline > 0) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = outline;
    ctx.lineJoin = "round";
    ctx.strokeText(shown, x, y);
  } else {
    ctx.fillStyle = colour;
    ctx.fillText(shown, x, y);
  }
  ctx.restore();
}

/** Greedy wrap of words into rows no wider than w. */
function wrap(ctx: CanvasRenderingContext2D, kind: Kind, words: Word[], px: number, w: number): Word[][] {
  const rows: Word[][] = [];
  let row: Word[] = [];
  const space = widthAt(ctx, kind, " ", px);
  let rw = 0;
  for (const word of words) {
    const ww = widthAt(ctx, kind, word.text, px);
    if (row.length && rw + space + ww > w) { rows.push(row); row = []; rw = 0; }
    rw += (row.length ? space : 0) + ww;
    row.push(word);
  }
  if (row.length) rows.push(row);
  return rows;
}

/** Words split into k rows of about equal length. */
function balance(words: Word[], k: number): Word[][] {
  const rows: Word[][] = [];
  const total = words.reduce((n, w) => n + w.text.length + 1, 0);
  let row: Word[] = [], acc = 0;
  for (const w of words) {
    row.push(w);
    acc += w.text.length + 1;
    if (rows.length < k - 1 && acc >= (total * (rows.length + 1)) / k) { rows.push(row); row = []; }
  }
  if (row.length) rows.push(row);
  return rows;
}

/** As few balanced rows as keep the type at least minPx: one to four. */
function rowsFor(ctx: CanvasRenderingContext2D, kind: Kind, words: Word[], w: number, maxPx: number, maxH = Infinity): { rows: Word[][]; px: number } {
  let best = { rows: [words], px: 0 };
  for (let k = 1; k <= Math.min(4, words.length); k++) {
    const rows = balance(words, k);
    const px = Math.min(maxPx, maxH / (k * 1.25), ...rows.map((r) => fit(ctx, kind, r.map((x) => x.text).join(" "), w)));
    if (px > best.px * 1.12) best = { rows, px };
  }
  return best;
}

/** Baseline-to-baseline distance for rows of type: Arabic needs room for its tall and deep letters. */
function leading(kind: Kind, px: number, rtl: boolean): number {
  return rtl ? px * 1.3 : px * capOf(kind, "A") * 1.18;
}

/** Lays out a row of words from x (or ending at x + w for right-to-left), returning each word's left edge. */
function placeRow(ctx: CanvasRenderingContext2D, kind: Kind, row: Word[], px: number, x: number, w: number, align: "left" | "center", rtl: boolean): number[] {
  const space = widthAt(ctx, kind, " ", px);
  const widths = row.map((r) => widthAt(ctx, kind, r.text, px));
  const total = widths.reduce((a, b) => a + b, 0) + space * (row.length - 1);
  let at = align === "center" ? x + (w - total) / 2 : rtl ? x + w - total : x;
  const order = rtl ? row.map((_, i) => row.length - 1 - i) : row.map((_, i) => i);
  const lefts: number[] = new Array(row.length);
  for (const i of order) { lefts[i] = at; at += widths[i] + space; }
  return lefts;
}

/* ---------- colour ---------- */

interface Scheme { bg: RGB; ink: RGB; block: RGB; quiet: RGB }

function luma(c: RGB): number {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
}

/** Ink that reads on a background: near-black on light fields, paper on dark. */
function inkOn(bg: RGB): RGB {
  return luma(bg) > 0.5 ? INK : PAPER;
}

/** The colour schemes a palette makes: dark, accent and paper grounds, each with an ink and a block colour. */
function schemes(pal: Palette): Scheme[] {
  const a = pal.accents, n = a.length;
  const dark = mixRGB(pal.deep, [0, 0, 0], 0.3);
  // On an accent ground the block is another accent when it shows, else the opposite of the ink.
  const onAccent = (bg: RGB, other: RGB): Scheme => {
    const ink = inkOn(bg);
    const block = Math.abs(luma(other) - luma(bg)) > 0.18 && Math.abs(luma(other) - luma(ink)) > 0.18 ? other : ink === PAPER ? dark : PAPER;
    return { bg, ink, block, quiet: mixRGB(bg, ink, 0.3) };
  };
  const out: Scheme[] = [
    { bg: dark, ink: PAPER, block: a[0], quiet: mixRGB(dark, PAPER, 0.4) },
    onAccent(a[0], a[2 % n]),
    { bg: PAPER, ink: INK, block: a[1 % n], quiet: mixRGB(PAPER, INK, 0.22) },
    { bg: dark, ink: PAPER, block: a[2 % n], quiet: mixRGB(dark, PAPER, 0.4) },
    onAccent(a[1 % n], a[3 % n]),
    { bg: PAPER, ink: INK, block: a[3 % n], quiet: mixRGB(PAPER, INK, 0.22) },
  ];
  return out;
}

/* ---------- compositions ---------- */

type Template = "hero" | "stack" | "diagonal" | "split" | "ring" | "count" | "outline" | "editorial";
const TEMPLATES: Template[] = ["hero", "stack", "split", "editorial", "diagonal", "count", "outline", "ring"];

/** Which composition a line takes: a fixed shuffle of them all, skipping ones that don't suit the line. */
function templateFor(line: Line): Template {
  const n = line.words.length;
  const suits = (t: Template) => {
    if (line.backing) return t === "outline" || t === "editorial";
    if (t === "count") return n >= 2 && n <= 5;
    if (t === "ring") return n >= 3 && n <= 9;
    if (t === "stack") return n <= 7;
    if (t === "editorial") return !line.rtl;
    return true;
  };
  const cycle = Math.floor(line.index / TEMPLATES.length);
  const order = [...TEMPLATES];
  const r = prng(cycle * 101 + 7);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  for (let k = 0; k < order.length; k++) {
    const t = order[(line.index + k) % order.length];
    if (suits(t)) return t;
  }
  return "hero";
}

interface Ctx2 {
  ctx: CanvasRenderingContext2D;
  frame: Frame;
  box: Rect;           // where type may go
  sc: Scheme;
  t: number;
  scale: number;       // 1 at 1080 on the short side
  bass: number; highs: number; hit: number;
  cuts: number;        // the Cuts setting
  bar: { index: number; since: number };
}

function fillBg(c: Ctx2): void {
  c.ctx.fillStyle = rgba(c.sc.bg, 1);
  c.ctx.fillRect(0, 0, c.frame.width, c.frame.height);
}

/**
 * The hero word, stretched by the bass and, when the top end is bright, sliced into bands
 * that slip sideways on the half-beat.
 */
function drawHero(c: Ctx2, kind: Kind, word: Word, x: number, y: number, px: number, colour: RGB, rtl: boolean, outline = 0): void {
  const { ctx } = c;
  const w = widthAt(ctx, kind, word.text, px);
  const p = landed(c.t, word);
  const stretch = 1 + 0.07 * c.bass;
  const cx = x + w / 2;
  ctx.save();
  ctx.translate(cx, y);
  ctx.scale(stretch, 1 + 0.015 * c.hit);
  ctx.translate(-cx, -y);
  const cut = clamp((c.highs - 0.35) * 1.8) * c.cuts;
  if (cut > 0.02 && p >= 1) {
    const r = prng(Math.floor(c.bar.index * 8 + c.bar.since * 4) * 131 + 5);
    const cap = px * capOf(kind, word.text);
    const bands: [number, number, number][] = [];
    for (let k = 0; k < 2; k++) {
      const top = y - cap * (0.15 + r() * 0.75), h = cap * (0.06 + r() * 0.16);
      bands.push([top, h, (r() < 0.5 ? -1 : 1) * (0.012 + r() * 0.03) * c.frame.width * cut]);
    }
    // Everything but the bands, then each band shifted.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-c.frame.width, -c.frame.height, c.frame.width * 3, c.frame.height * 3);
    for (const [top, h] of bands) ctx.rect(-c.frame.width, top, c.frame.width * 3, h);
    ctx.clip("evenodd");
    drawWord(ctx, kind, word.text, x, y, px, rgba(colour, 1), 1, rtl, outline);
    ctx.restore();
    for (const [top, h, dx] of bands) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(-c.frame.width, top, c.frame.width * 3, h);
      ctx.clip();
      drawWord(ctx, kind, word.text, x + dx, y, px, rgba(colour, 1), 1, rtl, outline);
      ctx.restore();
    }
  } else {
    drawWord(ctx, kind, word.text, x, y, px, rgba(colour, 1), p, rtl, outline);
  }
  ctx.restore();
}

/** One giant word cropped by the frame and drifting across it, the rest of the line set small around it. */
function hero(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  fillBg(c);
  const r = prng(line.seed);
  const hw = line.words[line.hero];
  const px = Math.min(fit(ctx, "condensed", hw.text, box.w * (1.2 + r() * 0.25)), (box.h * 0.48) / capOf("condensed", hw.text));
  const w = widthAt(ctx, "condensed", hw.text, px);
  const cap = px * capOf("condensed", hw.text);
  const drift = (c.t - line.start) * frame.width * 0.012 * (r() < 0.5 ? -1 : 1);
  const x = frame.width / 2 - w / 2 + drift;
  const y = box.y + box.h * (0.42 + r() * 0.16) + cap / 2;
  // The beat shape: a disc of the block colour behind the word.
  const disc = Math.min(box.w, box.h) * (0.26 + 0.05 * c.hit);
  ctx.fillStyle = rgba(c.sc.block, 1);
  ctx.beginPath();
  ctx.arc(box.x + box.w * (r() < 0.5 ? 0.22 : 0.78), y - cap * (r() < 0.5 ? 1.1 : -0.2), disc * ease(clamp((c.t - line.start) / 0.5)), 0, TAU);
  ctx.fill();
  drawHero(c, "condensed", hw, x, y, px, c.sc.ink, line.rtl);
  const small = Math.min(box.w * 0.075, px * 0.2);
  const before = line.words.slice(0, line.hero), after = line.words.slice(line.hero + 1);
  const setRows = (words: Word[], top: boolean) => {
    if (!words.length) return;
    const rows = wrap(ctx, "geometric", words, small, box.w);
    const lh = small * 1.15;
    rows.forEach((row, i) => {
      const ry = top ? y - cap - small * 0.6 - (rows.length - 1 - i) * lh : y + small * 1.5 + i * lh;
      const lefts = placeRow(ctx, "geometric", row, small, box.x, box.w, "left", line.rtl);
      row.forEach((wd, k) => drawWord(ctx, "geometric", wd.text, lefts[k], ry, small, rgba(c.sc.ink, 1), landed(c.t, wd), line.rtl));
    });
  };
  setRows(before, true);
  setRows(after, false);
}

/** Every row of words scaled to the full width, stacked like a poster headline. */
function sizes0(sizes: number[]): number {
  return Math.max(...sizes);
}

function stack(c: Ctx2, line: Line): void {
  const { ctx, box } = c;
  fillBg(c);
  // Short words ride with their neighbour so no row is a lone "a".
  const rows: Word[][] = [];
  for (const w of line.words) {
    const last = rows[rows.length - 1];
    if (last && (last.map((x) => x.text).join("").length < 4 || w.text.length < 3) && last.length < 3) last.push(w);
    else rows.push([w]);
  }
  while (rows.length > 5) {
    let best = 0;
    for (let i = 1; i < rows.length - 1; i++) if (rows[i].length + rows[i + 1].length < rows[best].length + rows[best + 1].length) best = i;
    rows.splice(best, 2, [...rows[best], ...rows[best + 1]]);
  }
  const texts = rows.map((r) => r.map((w) => w.text).join(" "));
  let sizes = texts.map((t) => fit(ctx, "condensed", t, box.w));
  const gap = line.rtl ? sizes0(sizes) * 0.35 : box.w * 0.02;
  let height = sizes.reduce((h, s, i) => h + s * capOf("condensed", texts[i]), 0) + gap * (rows.length - 1);
  const room = box.h * 0.86;
  if (height > room) { sizes = sizes.map((s) => (s * room) / height); height = room; }
  let y = box.y + (box.h - height) / 2;
  const heroRow = rows.findIndex((r) => r.includes(line.words[line.hero]));
  rows.forEach((row, i) => {
    const px = sizes[i], cap = px * capOf("condensed", texts[i]);
    y += cap;
    const lefts = placeRow(ctx, "condensed", row, px, box.x, box.w, "center", line.rtl);
    const colour = i === heroRow ? c.sc.block : c.sc.ink;
    row.forEach((w, k) => {
      if (w === line.words[line.hero]) drawHero(c, "condensed", w, lefts[k], y, px, colour, line.rtl);
      else drawWord(ctx, "condensed", w.text, lefts[k], y, px, rgba(colour, 1), landed(c.t, w), line.rtl);
    });
    y += gap;
  });
}

/** The frame cut in two fields of colour, and the line across the seam in each other's colours. */
function split(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  const W = frame.width, H = frame.height;
  const vertical = W > H;
  const r = prng(line.seed);
  // The seam leans with the low end, and jumps a little on the beat.
  const base = 0.5 + (r() - 0.5) * 0.2;
  const seam = (vertical ? W : H) * (base + 0.05 * (c.bass - 0.4) + 0.012 * c.hit);
  ctx.fillStyle = rgba(c.sc.bg, 1);
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = rgba(c.sc.block, 1);
  if (vertical) ctx.fillRect(seam, 0, W - seam, H); else ctx.fillRect(0, seam, W, H - seam);
  const { rows, px } = rowsFor(ctx, "condensed", line.words, box.w, box.h * 0.3, box.h * 0.8);
  const cap = px * capOf("condensed", line.text);
  const lh = leading("condensed", px, line.rtl);
  let y = (vertical ? H / 2 : seam) - (rows.length * lh) / 2 + cap;
  const twice = (clipA: boolean) => {
    ctx.save();
    ctx.beginPath();
    if (vertical) ctx.rect(clipA ? 0 : seam, 0, clipA ? seam : W - seam, H); else ctx.rect(0, clipA ? 0 : seam, W, clipA ? seam : H - seam);
    ctx.clip();
    const colour = clipA ? c.sc.block : c.sc.bg;
    let yy = y;
    for (const row of rows) {
      const lefts = placeRow(ctx, "condensed", row, px, box.x, box.w, "center", line.rtl);
      row.forEach((w, k) => drawWord(ctx, "condensed", w.text, lefts[k], yy, px, rgba(colour, 1), landed(c.t, w), line.rtl));
      yy += lh;
    }
    ctx.restore();
  };
  twice(true);
  twice(false);
}

/** Sans capitals and serif italics in turn, ragged right, as on a magazine spread. */
function editorial(c: Ctx2, line: Line): void {
  const { ctx, box } = c;
  fillBg(c);
  const kinds = line.words.map((_, i): Kind => (i % 2 === (line.seed & 1) ? "serif" : "condensed"));
  let px = box.w * 0.2;
  // Shrink until the whole line sits in the box.
  let laid: { w: Word; k: Kind; x: number; y: number }[] = [];
  for (let tries = 0; tries < 12; tries++) {
    laid = [];
    let x = box.x, y = box.y + px;
    const lh = px * 0.98;
    let ok = true;
    line.words.forEach((w, i) => {
      const k = kinds[i];
      const size = k === "serif" ? px * 1.08 : px;
      const ww = widthAt(ctx, k, w.text, size);
      if (x > box.x && x + ww > box.x + box.w) { x = box.x; y += lh; }
      if (ww > box.w) ok = false;
      laid.push({ w, k, x, y });
      x += ww + px * 0.22;
    });
    if (ok && y < box.y + box.h * 0.9) {
      // Centre the block vertically.
      const shift = (box.y + box.h - y) / 2 - px * 0.2;
      laid.forEach((l) => { l.y += shift; });
      break;
    }
    px *= 0.88;
  }
  // A thin rule over the block, drawn out as the line is sung.
  const top = laid.length ? laid[0].y - px * 1.05 : box.y;
  const progress = clamp((c.t - line.start) / Math.max(0.5, (line.words[line.words.length - 1]?.start ?? line.start) - line.start + 0.4));
  ctx.fillStyle = rgba(c.sc.block, 1);
  ctx.fillRect(box.x, top, box.w * ease(progress), Math.max(2, 6 * c.scale));
  for (const l of laid) {
    const size = l.k === "serif" ? px * 1.08 : px;
    const colour = l.w === line.words[line.hero] ? c.sc.block : c.sc.ink;
    if (l.w === line.words[line.hero]) drawHero(c, l.k, l.w, l.x, l.y, size, colour, false);
    else drawWord(ctx, l.k, l.w.text, l.x, l.y, size, rgba(colour, 1), landed(c.t, l.w), false);
  }
}

/** The line on a band of colour that crosses the frame at an angle. */
function diagonal(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  fillBg(c);
  const W = frame.width, H = frame.height;
  const r = prng(line.seed);
  const angle = (r() < 0.5 ? -1 : 1) * (0.16 + r() * 0.08);
  const { rows, px } = rowsFor(ctx, "geometric", line.words, box.w * 0.92, box.w * 0.16, box.h * 0.6);
  const cap = px * capOf("geometric", line.text);
  const lh = line.rtl ? px * 1.3 : cap * 1.35;
  const bandH = rows.length * lh + cap * 0.9;
  const enter = ease(clamp((c.t - line.start) / 0.45));
  ctx.save();
  ctx.translate(W / 2, box.y + box.h / 2);
  ctx.rotate(angle);
  const span = Math.hypot(W, H);
  ctx.fillStyle = rgba(c.sc.block, 1);
  const thick = bandH * (1 + 0.04 * c.hit);
  ctx.fillRect(-span / 2 - span * (1 - enter), -thick / 2, span, thick);
  // A second, thin band echoes it, nudged by the bass.
  ctx.fillStyle = rgba(c.sc.quiet, 1);
  ctx.fillRect(-span / 2, thick / 2 + cap * (0.5 + 0.4 * c.bass), span * enter, Math.max(3, cap * 0.12));
  const ink = inkOn(c.sc.block);
  let y = -((rows.length - 1) * lh) / 2 + cap / 2;
  for (const row of rows) {
    const lefts = placeRow(ctx, "geometric", row, px, -box.w * 0.46, box.w * 0.92, "center", line.rtl);
    row.forEach((w, k) => drawWord(ctx, "geometric", w.text, lefts[k], y, px, rgba(ink, 1), landed(c.t, w), line.rtl));
    y += lh;
  }
  ctx.restore();
}

/** One word at a time, filling the frame, with a counter of where the line is. */
function count(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  fillBg(c);
  let k = 0;
  for (let i = 0; i < line.words.length; i++) if (c.t >= line.words[i].start - 0.03) k = i;
  const w = line.words[k];
  const px = Math.min(fit(ctx, "condensed", w.text, box.w), box.h * 0.42);
  const ww = widthAt(ctx, "condensed", w.text, px);
  const cap = px * capOf("condensed", w.text);
  // Each word snaps in a touch large and settles.
  const p = clamp((c.t - w.start + 0.03) / 0.22);
  const snap = 1 + 0.08 * (1 - ease(p));
  const cx = frame.width / 2, cy = box.y + box.h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(snap, snap);
  ctx.translate(-cx, -cy);
  const colour = k === line.hero ? c.sc.block : c.sc.ink;
  drawHero(c, "condensed", { text: w.text, start: Math.min(w.start, c.t - 1) }, cx - ww / 2, cy + cap / 2, px, colour, line.rtl);
  ctx.restore();
  ctx.font = `500 ${Math.round(26 * c.scale)}px ${MONO}`;
  ctx.fillStyle = rgba(c.sc.ink, 0.7);
  ctx.textAlign = "center";
  ctx.fillText(`${String(k + 1).padStart(2, "0")} / ${String(line.words.length).padStart(2, "0")}`, cx, cy + cap / 2 + 70 * c.scale);
  // Ticks for the words still to come.
  const tick = 18 * c.scale;
  for (let i = 0; i < line.words.length; i++) {
    ctx.fillStyle = rgba(i <= k ? c.sc.block : c.sc.quiet, 1);
    ctx.fillRect(cx + (i - (line.words.length - 1) / 2) * tick * 1.8 - tick / 2, cy - cap / 2 - 70 * c.scale, tick, tick * 0.3);
  }
}

/** The hero word as a vast outline behind, the line itself small and solid in front, underlined as it's sung. */
function outline(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  fillBg(c);
  const hw = line.words[line.hero];
  const big = fit(ctx, "condensed", hw.text, box.w * 1.7);
  const bw = widthAt(ctx, "condensed", hw.text, big);
  const cap = big * capOf("condensed", hw.text);
  const drift = (c.t - line.start) * frame.width * 0.02;
  drawHero(c, "condensed", { text: hw.text, start: line.start }, frame.width / 2 - bw / 2 - drift + frame.width * 0.12, box.y + box.h / 2 + cap / 2, big, c.sc.quiet, line.rtl, Math.max(2, 4 * c.scale));
  const kind: Kind = line.backing ? "serif" : "geometric";
  const { rows, px } = rowsFor(ctx, kind, line.words, box.w * 0.9, box.w * 0.12);
  const lh = px * 1.2;
  let y = box.y + box.h / 2 - ((rows.length - 1) * lh) / 2 + px * 0.35;
  for (const row of rows) {
    const lefts = placeRow(ctx, kind, row, px, box.x + box.w * 0.05, box.w * 0.9, "center", line.rtl);
    row.forEach((w, k) => drawWord(ctx, kind, w.text, lefts[k], y, px, rgba(w === hw ? c.sc.block : c.sc.ink, 1), landed(c.t, w), line.rtl));
    y += lh;
  }
  const last = line.words[line.words.length - 1];
  const progress = clamp((c.t - line.start) / Math.max(0.5, last.start - line.start + 0.4));
  const uw = box.w * 0.5;
  ctx.fillStyle = rgba(c.sc.block, 1);
  ctx.fillRect(frame.width / 2 - uw / 2, y - lh + px * 0.45, uw * ease(progress), Math.max(2, 5 * c.scale));
}

/** The words around a slowly turning circle, the hero large in the middle. */
function ring(c: Ctx2, line: Line): void {
  const { ctx, box, frame } = c;
  fillBg(c);
  const cx = frame.width / 2, cy = box.y + box.h / 2;
  const R = Math.min(box.w, box.h) * 0.42;
  const others = line.words.filter((_, i) => i !== line.hero);
  const text = others.map((w) => w.text).join("  ");
  const px = Math.min(box.w * 0.07, fit(ctx, "geometric", `${text}  `, TAU * R * 0.9));
  const space = widthAt(ctx, "geometric", "  ", px);
  const spin = clockFor(c.frame).t * 0.12 + (c.t - line.start) * 0.05;
  ctx.fillStyle = rgba(c.sc.block, 1);
  ctx.beginPath();
  ctx.arc(cx, cy, R * (0.74 + 0.03 * c.hit), 0, TAU);
  ctx.fill();
  let a = -Math.PI / 2 + spin;
  for (const w of others) {
    const ww = widthAt(ctx, "geometric", w.text, px);
    const span = ww / R;
    ctx.save();
    ctx.translate(cx + Math.cos(a + span / 2) * R, cy + Math.sin(a + span / 2) * R);
    ctx.rotate(a + span / 2 + Math.PI / 2);
    drawWord(ctx, "geometric", w.text, -ww / 2, px * 0.36, px, rgba(c.sc.ink, 1), landed(c.t, w), line.rtl);
    ctx.restore();
    a += span + space / R;
  }
  const hw = line.words[line.hero];
  const hp = Math.min(fit(ctx, "serif", hw.text, R * 1.3), R * 0.7);
  const hwW = widthAt(ctx, "serif", hw.text, hp);
  drawHero(c, line.rtl ? "condensed" : "serif", hw, cx - hwW / 2, cy + hp * capOf("serif", hw.text) * 0.5, hp, inkOn(c.sc.block), line.rtl);
}

const DRAW: Record<Template, (c: Ctx2, line: Line) => void> = { hero, stack, split, editorial, diagonal, count, outline, ring };

/* ---------- without words ---------- */

/** Bauhaus shapes that rearrange on each bar: for passages without lyrics, and for silent loops. */
function shapes(c: Ctx2, seed: number, alpha = 1): void {
  const { ctx, frame } = c;
  const W = frame.width, H = frame.height, m = Math.min(W, H);
  const loop = frame.preset.loop;
  const clock = clockFor(frame);
  const r = prng(seed);
  const spots = Array.from({ length: 6 }, () => [0.15 + r() * 0.7, 0.15 + r() * 0.7] as [number, number]);
  const at = (k: number): [number, number] => {
    if (loop) {
      const a = clock.t * clock.speed(TAU / frame.duration) + k * 2.1;
      return [0.5 + 0.28 * Math.cos(a), 0.5 + 0.22 * Math.sin(a * (k % 2 ? 1 : -1))];
    }
    // Each bar the shapes move to new spots, sliding there over the first beat.
    const from = spots[(c.bar.index - 1 + k * 2 + 60) % spots.length], to = spots[(c.bar.index + k * 2 + 60) % spots.length];
    const p = ease(clamp(c.bar.since / 0.45));
    return [from[0] + (to[0] - from[0]) * p, from[1] + (to[1] - from[1]) * p];
  };
  ctx.save();
  ctx.globalAlpha = alpha;
  const [x0, y0] = at(0);
  ctx.fillStyle = rgba(c.sc.block, 1);
  ctx.beginPath();
  ctx.arc(x0 * W, y0 * H, m * (0.24 + 0.04 * c.bass + 0.02 * c.hit), 0, TAU);
  ctx.fill();
  const [x1, y1] = at(1);
  ctx.fillStyle = rgba(c.sc.ink, 1);
  ctx.save();
  ctx.translate(x1 * W, y1 * H);
  ctx.rotate((loop ? clock.t * clock.speed(TAU / frame.duration) : c.bar.index * 0.5) + 0.3);
  ctx.fillRect(-m * 0.36, -m * 0.035, m * 0.72, m * 0.07);
  ctx.restore();
  const [x2, y2] = at(2);
  ctx.strokeStyle = rgba(c.sc.quiet, 1);
  ctx.lineWidth = m * 0.02;
  ctx.beginPath();
  ctx.arc(x2 * W, y2 * H, m * (0.13 + 0.03 * c.highs), Math.PI, TAU);
  ctx.stroke();
  ctx.restore();
}

/** The title set as a composition of its own, changing every few bars: for songs or passages without lyrics. */
function instrumental(c: Ctx2, frame: Frame): void {
  const words = [frame.title, frame.artist].filter(Boolean).join(" ").trim();
  const scene = Math.floor(Math.max(0, c.bar.index) / BARS_PER_SCENE);
  if (!words || !frame.preset.text || frame.params.showText === false) {
    fillBg(c);
    shapes(c, scene + 3);
    return;
  }
  const beat = frame.track.bpm > 0 ? 60 / frame.track.bpm : 0.5;
  const start = frame.t - (c.bar.since + (c.bar.index % BARS_PER_SCENE) * beat * 4);
  const line = lineOf(words, start, start + 2, scene + 1000);
  fillBg(c);
  shapes(c, scene + 3, 0.9);
  const t = (["hero", "stack", "outline", "split", "diagonal"] as Template[])[scene % 5];
  DRAW[t](c, line);
}

/* ---------- details ---------- */

function fmtTime(t: number): string {
  const m = Math.floor(t / 60), s = Math.floor(t % 60), f = Math.floor((t % 1) * 100);
  return `${m}:${String(s).padStart(2, "0")}.${String(f).padStart(2, "0")}`;
}

/** Small mono labels in the corners and a ruler of the spectrum: the print details of a poster. */
function details(c: Ctx2, frame: Frame, lineIndex: number | null, alpha: number): void {
  const { ctx, box } = c;
  const size = Math.round(20 * c.scale);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = `500 ${size}px ${MONO}`;
  ctx.fillStyle = rgba(c.sc.ink, 0.72);
  ctx.letterSpacing = `${Math.round(size * 0.12)}px`;
  ctx.textBaseline = "alphabetic";
  const top = box.y - size * 1.4, bottom = box.y + box.h + size * 2;
  if (frame.params.showText !== false && (frame.title || frame.artist)) {
    ctx.textAlign = "left";
    ctx.fillText([frame.title, frame.artist].filter(Boolean).join(" — ").toUpperCase(), box.x, top);
  }
  ctx.textAlign = "right";
  ctx.fillText(lineIndex !== null ? `Nº ${String(lineIndex + 1).padStart(2, "0")}` : "—", box.x + box.w, top);
  ctx.textAlign = "left";
  ctx.fillText(fmtTime(frame.t), box.x, bottom);
  ctx.textAlign = "right";
  if (frame.track.bpm > 0) ctx.fillText(`${Math.round(frame.track.bpm)} BPM`, box.x + box.w, bottom);
  ctx.letterSpacing = "0px";
  // The ruler: one tick per spectrum bin, its height the bin's level.
  const spec = frame.features.spectrum;
  const n = spec.length, rw = box.w * 0.46, x0 = box.x + (box.w - rw) / 2;
  ctx.fillStyle = rgba(c.sc.ink, 0.6);
  for (let i = 0; i < n; i++) {
    const h = Math.max(1, size * 1.1 * spec[i]);
    ctx.fillRect(x0 + (i / n) * rw, bottom - h, Math.max(1, rw / n - 2 * c.scale), h);
  }
  ctx.restore();
}

/* ---------- the style ---------- */

export const verse: Style = {
  id: "verse",
  name: "Verse",
  description: "Your lyrics as the picture: every line set as its own poster, the words landing as they're sung, stretched by the bass and cut by the highs. Best with lyrics.",
  usesArt: false,
  params: [
    ...paletteParams(PRISMA),
    { key: "cuts", label: "Cuts", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "details", label: "Print details", kind: "toggle", default: true },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.4 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, PRISMA);
    const all = schemes(pal);
    const env = envelope(frame);
    const { width: W, height: H, features: f } = frame;
    const wide = W > H;
    const d = drive(frame);
    const beat = frame.track.bpm > 0 ? 60 / frame.track.bpm : 0.5;
    const bi = Math.max(0, f.beatIndex);
    const bar = { index: Math.floor(bi / 4), since: Number.isFinite(f.sinceBeat) ? f.sinceBeat + (bi % 4) * beat : 0 };
    const s = frame.safeArea;
    const box: Rect = wide
      ? { x: s.x + s.w * 0.04, y: s.y + s.h * 0.08, w: s.w * 0.92, h: s.h * 0.84 }
      : { x: s.x, y: s.y + s.h * 0.04, w: s.w, h: s.h * 0.92 };
    const make = (sc: Scheme): Ctx2 => ({
      ctx, frame, box, sc, t: frame.t, scale: Math.min(W, H) / 1080,
      bass: d.bass, highs: d.highs, hit: d.hit, cuts: Number(frame.params.cuts ?? 0.5), bar,
    });
    // The chord moves the block colour along the palette.
    const withChord = (sc: Scheme): Scheme => {
      const k = frame.features.chord.index % pal.accents.length;
      const block = sc.block === PAPER || luma(sc.bg) > 0.8 || luma(sc.block) < 0.12 ? sc.block : pal.accents[k];
      return Math.abs(luma(block) - luma(sc.bg)) > 0.12 ? { ...sc, block } : sc;
    };
    const lyric = frame.lyric;
    ctx.save();
    const scene = (index: number) => withChord(all[(index * 5 + 1) % all.length]);
    const drawLyric = (text: string, start: number, end: number, index: number) => {
      const line = lineOf(text, start, end, index);
      if (!line.words.length) return;
      DRAW[templateFor(line)](make(scene(index)), line);
    };
    const quiet = make(withChord(all[(Math.floor(bar.index / BARS_PER_SCENE) * 5 + 3) % all.length]));
    if (lyric && lyric.text.trim()) {
      const since = frame.t - lyric.start;
      const sc = make(scene(lyric.index));
      if (since < WIPE) {
        // The new composition sweeps over the old one from a side chosen per line.
        if (lyric.prev) drawLyric(lyric.prev, -100, -99, lyric.index - 1);
        else instrumental(quiet, frame);
        const p = ease(clamp(since / WIPE));
        const side = lineOf(lyric.text, 0, 1, lyric.index).seed % 4;
        ctx.save();
        ctx.beginPath();
        if (side === 0) ctx.rect(0, 0, W * p, H);
        else if (side === 1) ctx.rect(W * (1 - p), 0, W * p, H);
        else if (side === 2) ctx.rect(0, H * (1 - p), W, H * p);
        else ctx.rect(0, 0, W, H * p);
        ctx.clip();
        drawLyric(lyric.text, lyric.start, lyric.end, lyric.index);
        ctx.restore();
      } else {
        drawLyric(lyric.text, lyric.start, lyric.end, lyric.index);
      }
      if (frame.params.details !== false) details(sc, frame, lyric.index, env.text * 0.9);
    } else {
      // Between lines, and in songs without lyrics: the title, or shapes alone in a loop.
      if (frame.preset.loop || !frame.preset.text) {
        fillBg(quiet);
        shapes(quiet, 11);
      } else {
        instrumental(quiet, frame);
        if (frame.params.details !== false) details(quiet, frame, null, env.text * 0.9);
      }
    }
    if (env.intro < 1) {
      ctx.fillStyle = `rgba(0,0,0,${1 - env.intro})`;
      ctx.fillRect(0, 0, W, H);
    }
    drawFinish(ctx, frame, env.outro, false);
    ctx.restore();
  },
};
