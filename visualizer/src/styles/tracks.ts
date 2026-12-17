import { ease } from "../brand";
import type { FeatureTrack, Frame, Rect, Style } from "../types";
import { ARABIC, LYRIC_FONT, TAU, clamp, drawFinish, envelope, isBacking } from "./common";
import { mixRGB, rgba, type RGB } from "./palette";

// The song pulled apart into voice, instruments and drums, scrolling past a fixed playhead like a
// session in a studio, under a poster-like header with a record that shows how far the song has played.

const CONDENSED = `"Avenir Next Condensed", "Avenir Next", "Helvetica Neue", sans-serif`;
const KUFI = `"Noto Kufi Arabic", "Geeza Pro", sans-serif`;
const SANS = LYRIC_FONT;
const SEGMENTS = 16;      // lights in a track's level meter
const RING_BARS = 220;    // bars round the record
const TURNTABLE_RPS = 100 / 3 / 60;

/* ---------- looks ---------- */

interface Scheme { paper: RGB; ink: RGB; dark: RGB; voice: RGB; music: RGB; drums: RGB; accent: RGB }

const PAPER: RGB = [240, 232, 216];
const INK: RGB = [24, 24, 26];
const DARK: RGB = [26, 26, 28];

const LOOKS: { name: string; scheme: Scheme }[] = [
  { name: "Studio", scheme: { paper: PAPER, ink: INK, dark: DARK, voice: [238, 110, 64], music: [232, 196, 124], drums: [132, 190, 184], accent: [238, 106, 56] } },
  { name: "Prisma", scheme: { paper: [236, 232, 244], ink: [16, 10, 30], dark: [16, 12, 26], voice: [255, 60, 214], music: [126, 112, 255], drums: [40, 226, 150], accent: [255, 43, 217] } },
  { name: "Ocean", scheme: { paper: [226, 238, 240], ink: [8, 24, 34], dark: [8, 20, 30], voice: [48, 208, 190], music: [136, 202, 255], drums: [255, 150, 110], accent: [23, 195, 178] } },
  { name: "Dusk", scheme: { paper: [246, 232, 224], ink: [30, 14, 34], dark: [24, 12, 30], voice: [255, 122, 89], music: [214, 120, 214], drums: [250, 190, 104], accent: [255, 110, 80] } },
  { name: "Mono", scheme: { paper: [232, 232, 230], ink: [18, 18, 20], dark: [18, 18, 20], voice: [248, 248, 248], music: [176, 176, 176], drums: [112, 112, 112], accent: [150, 150, 156] } },
];
const CUSTOM = LOOKS.length;

const swatch = (s: Scheme) => `linear-gradient(135deg, ${rgba(s.voice, 1)}, ${rgba(s.music, 1)}, ${rgba(s.drums, 1)})`;

function hex(h: string): RGB {
  const v = h.replace("#", "");
  return [parseInt(v.slice(0, 2), 16) || 0, parseInt(v.slice(2, 4), 16) || 0, parseInt(v.slice(4, 6), 16) || 0];
}

function schemeOf(params: Record<string, unknown>): Scheme {
  const look = Number(params.look ?? 0);
  if (look !== CUSTOM) return (LOOKS[look] ?? LOOKS[0]).scheme;
  const voice = hex(String(params.colourVoice ?? "#ee6e40")), music = hex(String(params.colourMusic ?? "#e8c47c")), drums = hex(String(params.colourDrums ?? "#84beb8"));
  return { ...LOOKS[0].scheme, voice, music, drums, accent: voice };
}

/** The three tracks' names, then the word for a bar. */
const LABELS = ["VOICE", "INSTRUMENTS", "DRUMS", "BAR"];

/* ---------- layout ---------- */

interface Layout {
  wide: boolean;
  s: number;             // 1 at 1080 on the short side
  m: number;             // margin
  paper: Rect;
  dark: Rect;
  headY: number;
  type: Rect;
  ruleY: number;
  bpmY: number;
  vinyl: { cx: number; cy: number; r: number };
  ruler: Rect;
  lanes: Rect[];
  footY: number;
  play: number;         // the playhead's x
}

function layoutFor(W: number, H: number): Layout {
  const wide = W > H;
  const s = Math.min(W, H) / 1080;
  if (!wide) {
    const m = W * 0.075;
    const paperH = H * 0.34;
    const r = W * 0.13, reach = r * 1.45;
    const headY = H * 0.135;
    const ruleY = paperH - H * 0.052;
    const typeY = headY + H * 0.02;
    const cx = W - m - reach;
    const rulerH = H * 0.045, laneH = H * 0.122;
    const laneTop = paperH + rulerH;
    return {
      wide, s, m,
      paper: { x: 0, y: 0, w: W, h: paperH }, dark: { x: 0, y: paperH, w: W, h: H - paperH },
      headY, type: { x: m, y: typeY, w: cx - reach - m - W * 0.03, h: ruleY - typeY - H * 0.022 },
      ruleY, bpmY: ruleY + H * 0.03,
      vinyl: { cx, cy: H * 0.222, r },
      ruler: { x: 0, y: paperH, w: W, h: rulerH },
      lanes: [0, 1, 2].map((i) => ({ x: 0, y: laneTop + i * laneH, w: W, h: laneH })),
      footY: laneTop + 3 * laneH + H * 0.058, play: W / 2,
    };
  }
  const m = H * 0.07;
  const paperW = W * 0.36;
  const rulerY = H * 0.06, rulerH = H * 0.05, laneH = H * 0.243;
  const dark = { x: paperW, y: 0, w: W - paperW, h: H };
  const laneTop = rulerY + rulerH;
  const r = H * 0.1;
  return {
    wide, s, m,
    paper: { x: 0, y: 0, w: paperW, h: H }, dark,
    headY: H * 0.1, type: { x: m, y: H * 0.14, w: paperW - 2 * m, h: H * 0.34 },
    ruleY: H * 0.52, bpmY: H * 0.52 + H * 0.05,
    vinyl: { cx: paperW / 2, cy: H * 0.79, r },
    ruler: { x: dark.x, y: rulerY, w: dark.w, h: rulerH },
    lanes: [0, 1, 2].map((i) => ({ x: dark.x, y: laneTop + i * laneH, w: dark.w, h: laneH })),
    footY: laneTop + 3 * laneH + H * 0.07, play: dark.x + dark.w / 2,
  };
}

/* ---------- time and the bar grid ---------- */

function mmss(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** One beat of the grid: when it falls, whether it starts a bar, which bar, and which beat of it. */
interface Tick { time: number; bar: boolean; barNo: number; beat: number }

/**
 * The beats within `span` seconds of t. In a loop they repeat round it, so the ruler is the same
 * at the end as at the start; otherwise they're the song's own beats, counted from the first.
 */
function gridAt(frame: Frame, span: number): Tick[] {
  const { t } = frame;
  const out: Tick[] = [];
  if (frame.preset.loop) {
    const { start, end } = frame.range, d = end - start;
    const beats = frame.beats.filter((b) => b >= start - 1e-6 && b < end - 1e-6);
    if (!beats.length || d <= 0) return out;
    const reps = Math.ceil(span / d) + 1;
    for (let rep = -reps; rep <= reps; rep++) {
      beats.forEach((b, j) => {
        const time = b + rep * d;
        if (Math.abs(time - t) <= span) out.push({ time, bar: j % 4 === 0, barNo: Math.floor(j / 4) + 1, beat: j % 4 });
      });
    }
    return out.sort((a, b) => a.time - b.time);
  }
  const beats = frame.beats;
  let lo = 0, hi = beats.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (beats[mid] < t - span) lo = mid + 1; else hi = mid; }
  for (let i = lo; i < beats.length && beats[i] <= t + span; i++) out.push({ time: beats[i], bar: i % 4 === 0, barNo: Math.floor(i / 4) + 1, beat: i % 4 });
  return out;
}

/** The latest beat at or before t. */
function currentTick(grid: Tick[], t: number): Tick | null {
  let found: Tick | null = null;
  for (const g of grid) { if (g.time <= t) found = g; else break; }
  return found;
}

/* ---------- the tracks ---------- */

function hash(k: number): number {
  const x = Math.sin(k * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** The loudest the track gets between two moments, 0..1. */
function peakBetween(stem: Float32Array, rate: number, a: number, b: number): number {
  const i0 = Math.floor(a * rate), i1 = Math.max(i0 + 1, Math.ceil(b * rate));
  let m = 0;
  for (let i = Math.max(0, i0); i < Math.min(stem.length, i1); i++) if (stem[i] > m) m = stem[i];
  return m;
}

function drawLanes(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, sch: Scheme, windowSec: number): void {
  const { stems } = frame.track;
  const lanes: { stem: Float32Array; colour: RGB; name: string }[] = [
    { stem: stems.voice, colour: sch.voice, name: LABELS[0] },
    { stem: stems.music, colour: sch.music, name: LABELS[1] },
    { stem: stems.drums, colour: sch.drums, name: LABELS[2] },
  ];
  const { t } = frame;
  const loop = frame.preset.loop;
  const d = frame.duration, start = frame.range.start;
  const perSec = loop ? 26 : L.wide ? 30 : 26;
  // Bars sit on a fixed grid in song time and slide past the playhead; in a loop the grid divides the loop evenly.
  const cells = loop ? Math.max(1, Math.round(d * perSec)) : 0;
  const step = loop ? d / cells : 1 / perSec;
  const origin = loop ? start : 0;
  const pxPerSec = L.dark.w / windowSec;
  const pitch = step * pxPerSec, barW = Math.max(1.5, pitch * 0.62);
  const k0 = Math.floor((t - windowSec / 2 - origin) / step) - 1, k1 = Math.ceil((t + windowSec / 2 - origin) / step) + 1;
  const kick = frame.features.kick;
  lanes.forEach((lane, i) => {
    const r = L.lanes[i];
    const mid = r.y + r.h * 0.58, half = r.h * 0.34;
    const now = rgba(lane.colour, 1), later = rgba(mixRGB(lane.colour, sch.dark, 0.62), 1);
    for (const [played, fill] of [[true, now], [false, later]] as const) {
      ctx.beginPath();
      for (let k = k0; k <= k1; k++) {
        const tau = origin + k * step;
        const x = L.play + (tau - t) * pxPerSec;
        if ((x < L.play) !== played || x < r.x - pitch || x > r.x + r.w + pitch) continue;
        const wrapped = loop ? start + ((((tau - start) % d) + d) % d) : tau;
        let v = peakBetween(lane.stem, frame.track.stems.rate, wrapped, wrapped + step);
        if (!loop && (tau < 0 || tau > frame.track.duration)) v = 0;
        // Bars right at the playhead lift a little with each kick.
        const near = Math.exp(-(((x - L.play) / (pxPerSec * 0.45)) ** 2));
        const h = Math.max(0.8 * L.s, v * half * (0.86 + 0.14 * hash(k)) * (1 + 0.14 * kick * near * (i === 2 ? 1.6 : 0.6)));
        ctx.rect(x - barW / 2, mid - h, barW, h * 2);
      }
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.fillStyle = "rgba(255,255,255,0.07)";
    ctx.fillRect(r.x, r.y + r.h - 1, r.w, Math.max(1, L.s));
    // The label, and a meter of how loud the track is right now.
    const fs = Math.round(26 * L.s);
    ctx.font = `700 ${fs}px ${SANS}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.letterSpacing = `${Math.round(fs * 0.02)}px`;
    const ly = r.y + r.h * 0.17;
    ctx.fillStyle = rgba(sch.paper, 0.95);
    ctx.fillText(`0${i + 1}   ${lane.name}`, r.x + L.m * 0.75, ly);
    ctx.letterSpacing = "0px";
    const level = peakBetween(lane.stem, frame.track.stems.rate, t - 0.04, t + 0.04);
    const lit = Math.round(level * SEGMENTS);
    const mw = Math.min(r.w * 0.17, 200 * L.s), mx = r.x + r.w * (L.wide ? 0.62 : 0.685), sp = mw / SEGMENTS;
    for (let n = 0; n < SEGMENTS; n++) {
      ctx.fillStyle = n < lit ? rgba(lane.colour, 1) : "rgba(255,255,255,0.14)";
      ctx.fillRect(mx + n * sp, ly - 17 * L.s, sp * 0.72, 17 * L.s);
    }
  });
}

/* ---------- the ruler and the playhead ---------- */

function drawRuler(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, sch: Scheme, grid: Tick[], windowSec: number): void {
  const { ruler: r } = L;
  const pxPerSec = r.w / windowSec;
  const base = r.y + r.h;
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y - r.h, r.w, r.h * 3);
  ctx.clip();
  // The bar being played: its number stands over its first beat in place of the dot.
  const barStart = [...grid].reverse().find((g) => g.bar && g.time <= frame.t);
  for (const g of grid) {
    const x = L.play + (g.time - frame.t) * pxPerSec;
    ctx.fillStyle = g.bar ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.32)";
    const len = g.bar ? r.h * 0.55 : r.h * 0.28;
    ctx.fillRect(x - L.s, base - len, 2 * L.s, len);
    if (g === barStart) {
      ctx.font = `800 ${Math.round(30 * L.s)}px ${SANS}`;
      ctx.textAlign = "center";
      ctx.fillStyle = rgba(sch.paper, 1);
      ctx.fillText(String(g.barNo), x, base - r.h * 0.66);
    } else if (g.bar) {
      ctx.beginPath();
      ctx.arc(x, base - r.h * 0.78, 2.6 * L.s, 0, TAU);
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawPlayhead(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, sch: Scheme): void {
  const kick = frame.features.kick;
  const top = L.ruler.y + L.ruler.h, bottom = L.lanes[2].y + L.lanes[2].h;
  ctx.save();
  ctx.shadowColor = rgba(sch.accent, 0.9 * kick);
  ctx.shadowBlur = 22 * L.s * kick;
  ctx.fillStyle = rgba(sch.accent, 1);
  ctx.fillRect(L.play - (1.5 + 1.2 * kick) * L.s, top, (3 + 2.4 * kick) * L.s, bottom - top);
  ctx.beginPath();
  ctx.moveTo(L.play - 13 * L.s, top - 17 * L.s);
  ctx.lineTo(L.play + 13 * L.s, top - 17 * L.s);
  ctx.lineTo(L.play, top + 2 * L.s);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFooter(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, sch: Scheme, cur: Tick | null): void {
  const y = L.footY, x0 = L.dark.x + L.m * 0.75, x1 = L.dark.x + L.dark.w - L.m * 0.75;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `700 ${Math.round(22 * L.s)}px ${SANS}`;
  ctx.letterSpacing = `${Math.round(2.4 * L.s)}px`;
  ctx.fillStyle = "rgba(255,255,255,0.58)";
  ctx.fillText(LABELS[3], x0, y);
  const lw = ctx.measureText(LABELS[3]).width;
  ctx.letterSpacing = "0px";
  ctx.font = `800 ${Math.round(54 * L.s)}px ${SANS}`;
  ctx.fillStyle = rgba(sch.paper, 1);
  ctx.fillText(String(cur?.barNo ?? 1), x0 + lw + 22 * L.s, y + 4 * L.s);
  // Four lights, one for each beat of the bar.
  const sw = 62 * L.s, gap = 10 * L.s, total = 4 * sw + 3 * gap, bx = L.dark.x + L.dark.w / 2 - total / 2;
  for (let n = 0; n < 4; n++) {
    ctx.fillStyle = cur && n === cur.beat ? rgba(sch.accent, 1) : "rgba(255,255,255,0.2)";
    ctx.fillRect(bx + n * (sw + gap), y - 22 * L.s, sw, 22 * L.s);
  }
  ctx.textAlign = "right";
  ctx.font = `800 ${Math.round(34 * L.s)}px ${SANS}`;
  ctx.fillStyle = rgba(sch.paper, 1);
  ctx.fillText(`${mmss(frame.local)} / ${mmss(frame.duration)}`, x1, y + 2 * L.s);
  ctx.restore();
}

/* ---------- the record ---------- */

const overviews = new WeakMap<FeatureTrack, Map<string, Float32Array>>();

/** The song's loudness in `RING_BARS` stretches across [from, to), 0..1. */
function overviewOf(track: FeatureTrack, from: number, to: number): Float32Array {
  let byKey = overviews.get(track);
  if (!byKey) { byKey = new Map(); overviews.set(track, byKey); }
  const key = `${from.toFixed(2)}|${to.toFixed(2)}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const out = new Float32Array(RING_BARS);
  let max = 0;
  for (let i = 0; i < RING_BARS; i++) {
    const a = Math.max(0, Math.floor((from + ((to - from) * i) / RING_BARS) * track.fps));
    const b = Math.min(track.frameCount, Math.max(a + 1, Math.floor((from + ((to - from) * (i + 1)) / RING_BARS) * track.fps)));
    let sum = 0;
    for (let f = a; f < b; f++) sum += track.level[f];
    out[i] = sum / Math.max(1, b - a);
    if (out[i] > max) max = out[i];
  }
  for (let i = 0; i < RING_BARS; i++) out[i] = max > 0 ? (out[i] / max) ** 0.8 : 0;
  byKey.set(key, out);
  return out;
}

function drawRecord(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, sch: Scheme, cur: Tick | null): void {
  const { cx, cy, r } = L.vinyl;
  const loop = frame.preset.loop;
  const track = frame.track;
  const from = loop ? frame.range.start : 0, to = loop ? frame.range.end : track.duration;
  const progress = clamp(loop ? frame.local / frame.duration : frame.t / track.duration);
  const over = overviewOf(track, from, to);
  const kick = frame.features.kick;
  const inner = r * 1.05;
  const unplayed = mixRGB(sch.paper, sch.ink, 0.72);
  // The ring of loudness: what has played in the accent colour, what's still to come in grey. In a loop
  // there is no beginning to return to, so the accent trails the needle round and fades behind it.
  const lw = (TAU * inner * 0.52) / RING_BARS;
  ctx.save();
  ctx.lineWidth = lw;
  ctx.lineCap = "butt";
  const live = (i: number) => (Math.abs((i + 0.5) / RING_BARS - progress) < 1.6 / RING_BARS ? 1 + 0.45 * kick : 1);
  const bar = (i: number) => {
    const len = r * (0.06 + 0.4 * over[i]) * live(i);
    const a = -Math.PI / 2 + ((i + 0.5) / RING_BARS) * TAU;
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * (inner + len), cy + Math.sin(a) * (inner + len));
    return inner + len;
  };
  const tipBar = Math.min(RING_BARS - 1, Math.floor(progress * RING_BARS));
  let tipAt = inner + r * 0.1;
  if (loop) {
    for (let i = 0; i < RING_BARS; i++) {
      const behind = ((progress - (i + 0.5) / RING_BARS) % 1 + 1) % 1;
      ctx.beginPath();
      const tip = bar(i);
      if (i === tipBar) tipAt = tip;
      ctx.strokeStyle = rgba(mixRGB(unplayed, sch.accent, ease(clamp(1 - behind / 0.5))), 1);
      ctx.stroke();
    }
  } else {
    for (const played of [true, false]) {
      ctx.beginPath();
      for (let i = 0; i < RING_BARS; i++) {
        if (((i + 0.5) / RING_BARS <= progress) !== played) continue;
        const tip = bar(i);
        if (i === tipBar) tipAt = tip;
      }
      ctx.strokeStyle = rgba(played ? sch.accent : unplayed, 1);
      ctx.stroke();
    }
  }
  // The disc: black, grooved, with a slow sheen, turning at a record's speed.
  const bump = 1 + 0.012 * kick;
  ctx.beginPath();
  ctx.arc(cx, cy, r * bump, 0, TAU);
  ctx.fillStyle = rgba(sch.ink, 1);
  ctx.fill();
  ctx.lineWidth = Math.max(1, 1.2 * L.s);
  for (let g = 0; g < 30; g++) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * (0.52 + 0.46 * (g / 30)), 0, TAU);
    ctx.strokeStyle = `rgba(255,255,255,${g % 4 === 0 ? 0.1 : 0.05})`;
    ctx.stroke();
  }
  const spin = loop ? (frame.local / frame.duration) * TAU * Math.max(1, Math.round(frame.duration * TURNTABLE_RPS)) : frame.t * TURNTABLE_RPS * TAU;
  ctx.fillStyle = "rgba(255,255,255,0.045)";
  for (const a0 of [spin, spin + Math.PI]) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r * 0.97, a0, a0 + 0.55);
    ctx.closePath();
    ctx.fill();
  }
  // The label with the time, or the bar when times aren't shown.
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.46, 0, TAU);
  ctx.fillStyle = rgba(sch.accent, 1);
  ctx.fill();
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = rgba(sch.ink, 1);
  const main = frame.preset.text ? mmss(frame.t) : String(cur?.barNo ?? 1).padStart(2, "0");
  const sub = frame.preset.text ? mmss(track.duration) : LABELS[3];
  ctx.font = `800 ${Math.round(r * 0.24)}px ${SANS}`;
  ctx.fillText(main, cx, cy + r * 0.04);
  ctx.font = `700 ${Math.round(r * 0.15)}px ${SANS}`;
  ctx.globalAlpha = 0.78;
  ctx.fillText(sub, cx, cy + r * 0.24);
  ctx.globalAlpha = 1;
  // The needle: from the label out to the part of the ring being played.
  const a = -Math.PI / 2 + progress * TAU;
  ctx.strokeStyle = "rgba(255,255,255,0.96)";
  ctx.lineWidth = 3.2 * L.s;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(a) * r * 0.5, cy + Math.sin(a) * r * 0.5);
  ctx.lineTo(cx + Math.cos(a) * (tipAt + r * 0.08), cy + Math.sin(a) * (tipAt + r * 0.08));
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx + Math.cos(a) * (tipAt + r * 0.08), cy + Math.sin(a) * (tipAt + r * 0.08), r * 0.055, 0, TAU);
  ctx.fillStyle = rgba(sch.ink, 1);
  ctx.fill();
  ctx.restore();
}

/* ---------- the type ---------- */

interface Word { text: string; start: number }

/** The line's words, each timed by its share of the letters across the sung part of the line. */
function wordsOf(text: string, start: number, end: number): Word[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  const sung = Math.max(0.5, Math.min((end - start) * 0.85, text.length * 0.075 + 0.4));
  const total = parts.reduce((n, p) => n + p.length + 1.5, 0);
  let at = start;
  return parts.map((p) => {
    const w = { text: p, start: at };
    at += ((p.length + 1.5) / total) * sung;
    return w;
  });
}

/**
 * Sets words in heavy condensed capitals in the box, in as few balanced rows as keep the type large,
 * and draws them: a word not yet sung is pale, and takes its full colour as it comes.
 */
function drawType(ctx: CanvasRenderingContext2D, words: Word[], rtl: boolean, box: Rect, maxPx: number, ink: RGB, t: number, alpha: number): void {
  if (!words.length || alpha <= 0.01) return;
  const font = (px: number) => (rtl ? `800 ${Math.round(px * 0.78)}px ${KUFI}` : `800 ${Math.round(px)}px ${CONDENSED}`);
  const casing = (s: string) => (rtl ? s : s.toUpperCase());
  const at100 = (s: string) => { ctx.font = font(100); return ctx.measureText(casing(s)).width; };
  const lineH = rtl ? 1.25 : 0.92, cap = rtl ? 0.8 : 0.72;
  let best = { k: 1, px: 0, rows: [words] as Word[][] };
  for (let k = 1; k <= Math.min(3, words.length); k++) {
    const rows: Word[][] = [];
    const total = words.reduce((n, w) => n + w.text.length + 1, 0);
    let row: Word[] = [], acc = 0;
    for (const w of words) {
      row.push(w);
      acc += w.text.length + 1;
      if (rows.length < k - 1 && acc >= (total * (rows.length + 1)) / k) { rows.push(row); row = []; }
    }
    if (row.length) rows.push(row);
    const px = Math.min(maxPx, box.h / (cap + lineH * (rows.length - 1)), ...rows.map((r) => (box.w * 100) / at100(r.map((w) => w.text).join(" "))));
    if (px > best.px * 1.1 || best.px === 0) best = { k, px, rows };
  }
  const { px, rows } = best;
  ctx.save();
  ctx.font = font(px);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const space = ctx.measureText(" ").width;
  rows.forEach((row, ri) => {
    const widths = row.map((w) => ctx.measureText(casing(w.text)).width);
    const total = widths.reduce((a, b) => a + b, 0) + space * (row.length - 1);
    let x = rtl ? box.x + box.w - total : box.x;
    const order = rtl ? row.map((_, i) => row.length - 1 - i) : row.map((_, i) => i);
    const y = box.y + px * cap + ri * px * lineH;
    for (const i of order) {
      const lit = ease(clamp((t - row[i].start + 0.04) / 0.16));
      ctx.fillStyle = rgba(ink, alpha * (0.2 + 0.8 * lit));
      ctx.fillText(casing(row[i].text), x, y);
      x += widths[i] + space;
    }
  });
  ctx.restore();
}

/* ---------- the style ---------- */

export const tracks: Style = {
  id: "tracks",
  name: "Tracks",
  description: "Your song pulled apart into voice, instruments and drums, scrolling past a playhead like a session in the studio, with a record showing how far it has played. The lyrics are set big on the poster above.",
  usesArt: false,
  params: [
    {
      key: "look", label: "Colours", kind: "choice", default: 0, choices: [...LOOKS.map((_, i) => i), CUSTOM],
      labels: [...LOOKS.map((l) => l.name), "Custom"], swatches: [...LOOKS.map((l) => swatch(l.scheme)), "conic-gradient(#f66, #fd6, #6f9, #6cf, #c6f, #f66)"],
    },
    { key: "colourVoice", label: "Voice colour", kind: "colour", default: "#ee6e40", showIf: { key: "look", equals: CUSTOM } },
    { key: "colourMusic", label: "Instruments colour", kind: "colour", default: "#e8c47c", showIf: { key: "look", equals: CUSTOM } },
    { key: "colourDrums", label: "Drums colour", kind: "colour", default: "#84beb8", showIf: { key: "look", equals: CUSTOM } },
    { key: "zoom", label: "Time shown", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.25 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const { width: W, height: H } = frame;
    const sch = schemeOf(frame.params);
    const L = layoutFor(W, H);
    const env = envelope(frame);
    const zoom = Number(frame.params.zoom ?? 0.5);
    const windowSec = (L.wide ? 14 : 9.5) * (1.5 - 0.95 * zoom) / 1.025;
    const grid = gridAt(frame, windowSec * 0.5 + 8);
    const cur = currentTick(grid, frame.t);
    ctx.save();
    ctx.fillStyle = rgba(sch.dark, 1);
    ctx.fillRect(0, 0, W, H);
    drawLanes(ctx, frame, L, sch, windowSec);
    drawRuler(ctx, frame, L, sch, grid, windowSec);
    drawPlayhead(ctx, frame, L, sch);
    drawFooter(ctx, frame, L, sch, cur);
    // The poster: paper, a small heading, the big type, and the tempo.
    ctx.fillStyle = rgba(sch.paper, 1);
    ctx.fillRect(L.paper.x, L.paper.y, L.paper.w, L.paper.h);
    const shownText = frame.preset.text && frame.params.showText !== false;
    const lyric = frame.lyric;
    const title = frame.title || frame.artist || "Untitled";
    const fs = Math.round(26 * L.s);
    ctx.font = `700 ${fs}px ${SANS}`;
    ctx.letterSpacing = `${Math.round(fs * 0.1)}px`;
    ctx.textAlign = "left";
    ctx.fillStyle = rgba(sch.ink, 0.85 * env.text);
    const heading = !shownText ? (frame.preset.text ? "" : LABELS[3]) : lyric ? frame.title : frame.artist;
    if (heading) ctx.fillText(heading.toUpperCase(), L.m, L.headY);
    ctx.letterSpacing = "0px";
    const maxPx = L.wide ? L.type.h * 0.5 : L.type.h * 0.52;
    if (lyric && lyric.text.trim()) {
      const backing = isBacking(lyric.text);
      const text = backing ? lyric.text.trim().slice(1, -1) : lyric.text;
      const enter = ease(clamp((frame.t - lyric.start) / 0.28));
      const box = { ...L.type, y: L.type.y + (1 - enter) * L.type.h * 0.06 };
      drawType(ctx, wordsOf(text, lyric.start, lyric.end), ARABIC.test(text), box, maxPx * (backing ? 0.8 : 1), sch.ink, frame.t, env.text * enter * (backing ? 0.75 : 1));
    } else if (shownText) {
      drawType(ctx, wordsOf(title, -1e9, -1e9 + 1), ARABIC.test(title), L.type, maxPx, sch.ink, frame.t, env.text);
    } else {
      drawType(ctx, [{ text: String(cur?.barNo ?? 1).padStart(2, "0"), start: -1e9 }], false, L.type, maxPx * 1.4, sch.ink, frame.t, 1);
    }
    // The rule, tempo and metre.
    ctx.fillStyle = rgba(sch.ink, 1);
    ctx.fillRect(L.type.x, L.ruleY, L.type.w, Math.max(2, 2.4 * L.s));
    ctx.font = `700 ${Math.round(28 * L.s)}px ${SANS}`;
    ctx.textBaseline = "alphabetic";
    if (frame.track.bpm > 0) ctx.fillText(`${Math.round(frame.track.bpm)} BPM`, L.type.x, L.bpmY);
    ctx.textAlign = "right";
    ctx.fillText("4/4", L.type.x + L.type.w, L.bpmY);
    ctx.textAlign = "left";
    drawRecord(ctx, frame, L, sch, cur);
    if (env.intro < 1) {
      ctx.fillStyle = `rgba(0,0,0,${1 - env.intro})`;
      ctx.fillRect(0, 0, W, H);
    }
    drawFinish(ctx, frame, env.outro, false);
    ctx.restore();
  },
};
