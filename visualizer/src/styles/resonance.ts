import { ease } from "../brand";
import type { ActiveLyric, FeatureTrack, Frame, Style } from "../types";
import { ARABIC, LYRIC_FONT, TAU, clamp, clockFor, displayFont, drawFinish, drawScale, drive, envelope, isBacking, musicClock, prng } from "./common";
import { chosenPalette, makeCanvas, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

// Chladni figures: sand on a vibrating plate gathers on the lines that stay still, and every
// chord of the song shakes it into a new figure. Lyrics are poured in sand as they're sung.

const GOLD = 1;
const MAX_GRAINS = 40000;
const BASE_GRAINS = 30000;     // at full size and density 1
const TRANSITION = 1.1;        // seconds for the sand to settle into a new figure
const SPREAD = 0.45;           // seconds the settling travels from the middle to the corners
const LONG_HOLD = 8;           // beats a chord may hold before the plate is shaken anew
const MORPHS = 7;              // settled sets computed across each figure's morph
const NEWTON_STEPS = 7;
const MASK_CELL = 3;          // frame pixels per pixel of a lyric's letter mask
const ARABIC_SAND = `"Noto Kufi Arabic", "Geeza Pro", sans-serif`;

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- the figures ---------- */

/**
 * A plate mode: f = cos(nπu)cos(mπv) + c·cos(mπu)cos(nπv); sand gathers where f = 0.
 * As c runs from −1 to 1 the figure morphs through the family, as a real plate's does
 * when the pitch sweeps between two of its resonances.
 */
interface Mode { n: number; m: number }

const MODES: Mode[] = (() => {
  const out: Mode[] = [];
  for (let n = 1; n <= 9; n++) for (let m = n + 1; m <= 10; m++) out.push({ n, m });
  return out.sort((a, b) => a.n + a.m - (b.n + b.m) || a.n - b.n);
})();

/** The modes from simple to intricate, in three tiers. */
function tier(k: number): Mode[] {
  const lo = [5, 8, 12][k], hi = [7, 11, 15][k];
  return MODES.filter((m) => m.n + m.m >= lo && m.n + m.m <= hi);
}
const TIERS = [tier(0), tier(1), tier(2)];

/**
 * When the plate takes each figure: on every chord change, and anew in a long-held chord
 * every couple of bars. Each has its own resting point in the morph, which the music moves it around.
 */
interface Event { time: number; mode: Mode; bias: number }

const events = new WeakMap<FeatureTrack, Map<string, Event[]>>();

function figureEvents(track: FeatureTrack, beats: number[], complexity: number): Event[] {
  let byKey = events.get(track);
  if (!byKey) { byKey = new Map(); events.set(track, byKey); }
  const key = `${complexity.toFixed(2)}|${beats.length}`;
  const cached = byKey.get(key);
  if (cached) return cached;
  const beat = track.bpm > 0 ? 60 / track.bpm : 0.5;
  const out: Event[] = [];
  let last: Mode | null = null;
  track.chords.forEach((c, k) => {
    const end = k + 1 < track.chords.length ? track.chords[k + 1].time : track.duration;
    // Quiet chords take simple figures, loud ones intricate; the setting shifts the whole song.
    const t = Math.round(clamp(c.level * 2.6 - 0.45 + (complexity - 0.5) * 2, 0, 2));
    const list = TIERS[t];
    const j = (c.root * 5 + (c.minor ? 7 : 0)) % list.length;
    for (let time = c.time, step = 0; time < end - 0.5; step++) {
      // The next figure must look clearly different from the last.
      let mode = list[(j + step * 3) % list.length];
      for (let k = 1; k < list.length && last && Math.abs(mode.n - last.n) + Math.abs(mode.m - last.m) < 2; k++) mode = list[(j + step * 3 + k) % list.length];
      const r = prng(out.length * 977 + 31);
      out.push({ time, mode, bias: (r() < 0.5 ? -1 : 1) * (0.5 + 0.45 * r()) });
      last = mode;
      // Hold until the next chord, or for LONG_HOLD beats, landing on a beat.
      const next = time + LONG_HOLD * beat;
      const landed = beats.find((b) => b >= next - beat * 0.5) ?? next;
      time = landed;
    }
  });
  if (!out.length) out.push({ time: 0, mode: TIERS[0][0], bias: 0.8 });
  byKey.set(key, out);
  return out;
}

function eventAt(list: Event[], t: number): number {
  let lo = 0, hi = list.length - 1, found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].time <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/* ---------- the grains ---------- */

/** Fixed per-grain randomness: where it starts, how it wobbles, which lyric letter it may join. */
interface Grains {
  bx: Float32Array; by: Float32Array;   // scattered start, in plate units
  ang: Float32Array; freq: Float32Array; phase: Float32Array;
  pick: Float32Array; lyric: Float32Array; size: Float32Array;
  spread: Float32Array;                  // how far off the still line it rests, so lines have body
  jx: Float32Array; jy: Float32Array;    // where in its letter's pixel it lands, so letters aren't dotted
}

let grainsCache: Grains | null = null;

function grains(): Grains {
  if (grainsCache) return grainsCache;
  const r = prng(4242);
  const f = () => new Float32Array(MAX_GRAINS);
  const g: Grains = { bx: f(), by: f(), ang: f(), freq: f(), phase: f(), pick: f(), lyric: f(), size: f(), spread: f(), jx: f(), jy: f() };
  for (let i = 0; i < MAX_GRAINS; i++) {
    g.bx[i] = r(); g.by[i] = r();
    g.ang[i] = r() * TAU; g.freq[i] = 9 + r() * 14; g.phase[i] = r() * TAU;
    g.pick[i] = r(); g.lyric[i] = r(); g.size[i] = 0.6 + r() * 0.8;
    g.spread[i] = (r() + r() + r() - 1.5) * 0.0042;
    g.jx[i] = r() - 0.5; g.jy[i] = r() - 0.5;
  }
  grainsCache = g;
  return g;
}

/** Where each grain settles on a figure: its start point slid downhill onto the nearest still line. */
interface Settled { x: Float32Array; y: Float32Array; loose: Uint8Array }

const settledCache = new Map<string, Settled>();

/** The morph value of each settled set: −1 to 1 in MORPHS steps. */
function morphAt(k: number): number {
  return -1 + (2 * k) / (MORPHS - 1);
}

function settle(mode: Mode, c: number, aspect: number): Settled {
  const key = `${mode.n},${mode.m},${c.toFixed(3)},${aspect.toFixed(3)}`;
  const hit = settledCache.get(key);
  if (hit) return hit;
  const g = grains();
  const x = new Float32Array(MAX_GRAINS), y = new Float32Array(MAX_GRAINS), loose = new Uint8Array(MAX_GRAINS);
  const { n, m } = mode;
  const pn = Math.PI * n, pm = Math.PI * m;
  // The plate is a square of the frame's short side; it carries on past it to fill the frame.
  const w = aspect >= 1 ? aspect : 1, h = aspect >= 1 ? 1 : 1 / aspect;
  for (let i = 0; i < MAX_GRAINS; i++) {
    let u = (g.bx[i] - 0.5) * w + 0.5, v = (g.by[i] - 0.5) * h + 0.5;
    let f = 0, gu = 0, gv = 0;
    for (let k = 0; k < NEWTON_STEPS; k++) {
      const cnu = Math.cos(pn * u), snu = Math.sin(pn * u), cmu = Math.cos(pm * u), smu = Math.sin(pm * u);
      const cnv = Math.cos(pn * v), snv = Math.sin(pn * v), cmv = Math.cos(pm * v), smv = Math.sin(pm * v);
      f = cnu * cmv + c * cmu * cnv;
      gu = -pn * snu * cmv - c * pm * smu * cnv;
      gv = -pm * cnu * smv - c * pn * cmu * snv;
      const g2 = gu * gu + gv * gv + 1e-6;
      let du = (f * gu) / g2, dv = (f * gv) / g2;
      const step = Math.hypot(du, dv), cap = 0.04;
      if (step > cap) { du *= cap / step; dv *= cap / step; }
      u -= du; v -= dv;
    }
    const gl = Math.sqrt(gu * gu + gv * gv) + 1e-6;
    x[i] = u + (gu / gl) * g.spread[i]; y[i] = v + (gv / gl) * g.spread[i];
    // Grains that didn't reach a line stay scattered, as real sand does.
    loose[i] = Math.abs(f) / Math.sqrt(gu * gu + gv * gv + 1e-6) > 0.006 ? 1 : 0;
  }
  const out = { x, y, loose };
  settledCache.set(key, out);
  if (settledCache.size > 96) settledCache.delete(settledCache.keys().next().value!);
  return out;
}

/** A figure part-way through its morph: the two nearest settled sets and the share between them. */
interface Shape { a: Settled; b: Settled; f: number }

function shapeOf(mode: Mode, c: number, aspect: number): Shape {
  const k = ((clamp(c, -1, 1) + 1) / 2) * (MORPHS - 1);
  const k0 = Math.min(MORPHS - 2, Math.floor(k));
  return { a: settle(mode, morphAt(k0), aspect), b: settle(mode, morphAt(k0 + 1), aspect), f: k - k0 };
}

/* ---------- lyrics in sand ---------- */

/** The letters of a line as points to pour sand into, in reading order (0..1). */
interface TextMask { x: Float32Array; y: Float32Array; order: Float32Array; count: number }

const masks = new Map<string, TextMask>();

function sandFont(text: string, px: number): string {
  return ARABIC.test(text) ? `700 ${Math.round(px * 0.92)}px ${ARABIC_SAND}` : `800 ${px}px ${LYRIC_FONT}`;
}

function textMask(text: string, W: number, H: number, cx: number, cy: number, maxW: number, size: number): TextMask {
  const key = `${text}|${W}x${H}|${cx | 0},${cy | 0}|${maxW | 0}|${size | 0}`;
  const hit = masks.get(key);
  if (hit) return hit;
  const k = 1 / MASK_CELL;
  const mw = Math.ceil(W * k), mh = Math.ceil(H * k);
  const c = makeCanvas(mw, mh);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  const rtl = ARABIC.test(text);
  // Wrap into at most three rows, shrinking the type when the line is long.
  let px = size, rows: string[] = [];
  for (let tries = 0; tries < 8; tries++) {
    g.font = sandFont(text, px * k);
    rows = [];
    let row = "";
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const next = row ? `${row} ${word}` : word;
      if (row && g.measureText(next).width > maxW * k) { rows.push(row); row = word; } else row = next;
    }
    if (row) rows.push(row);
    if (rows.length <= 3 && rows.every((r) => g.measureText(r).width <= maxW * k)) break;
    px *= 0.86;
  }
  const lineH = px * (rtl ? 1.45 : 1.12) * k;
  g.fillStyle = "#fff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.direction = rtl ? "rtl" : "ltr";
  const top = cy * k - ((rows.length - 1) * lineH) / 2;
  rows.forEach((r, i) => g.fillText(r, (cx * k), top + i * lineH));
  const data = g.getImageData(0, 0, mw, mh).data;
  const xs: number[] = [], ys: number[] = [], os: number[] = [];
  const rowSpan = rows.length;
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      if (data[(y * mw + x) * 4 + 3] < 110) continue;
      xs.push((x + 0.5) / k); ys.push((y + 0.5) / k);
      // Sand arrives in reading order: row by row, left to right (right to left for Arabic).
      const row = clamp(Math.floor((y - (top - lineH / 2)) / lineH), 0, rowSpan - 1);
      const along = (x / mw - (0.5 - maxW / W / 2)) / (maxW / W);
      os.push((row + clamp(rtl ? 1 - along : along)) / rowSpan);
    }
  }
  const mask = { x: Float32Array.from(xs), y: Float32Array.from(ys), order: Float32Array.from(os), count: xs.length };
  masks.set(key, mask);
  if (masks.size > 12) masks.delete(masks.keys().next().value!);
  return mask;
}

interface Pour { mask: TextMask; start: number; sung: number; leave: number; share: number }

/** The lines that hold sand at this moment: the one being sung, and the one before as it hands over. */
function pours(frame: Frame, layout: { cx: number; cy: number; maxW: number; size: number }): { now: Pour | null; before: Pour | null } {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric || frame.params.sandLyrics === false) return { now: null, before: null };
  const make = (text: string, start: number, end: number, follows: boolean): Pour | null => {
    const backing = isBacking(text);
    const shown = backing ? text.trim().slice(1, -1) : text;
    if (!shown.trim()) return null;
    const mask = textMask(shown, frame.width, frame.height, layout.cx, layout.cy, layout.maxW, layout.size * (backing ? 0.78 : 1));
    if (!mask.count) return null;
    const sung = Math.max(0.6, Math.min((end - start) * 0.8, shown.length * 0.07 + 0.5));
    return { mask, start, sung, leave: follows ? Infinity : end - 0.6, share: backing ? 0.3 : 0.5 };
  };
  const now = make(lyric.text, lyric.start, lyric.until, lyric.handover);
  const before = lyric.prev ? make(lyric.prev, lyric.start - 4, lyric.start, true) : null;
  return { now, before };
}

/* ---------- drawing ---------- */

interface Buffers { gw: number; gh: number; sand: Float32Array; lit: Float32Array; canvas: Canvas; image: ImageData; glow: Canvas }

const buffers = new Map<string, Buffers>();

function buffersFor(gw: number, gh: number): Buffers {
  const key = `${gw}x${gh}`;
  let b = buffers.get(key);
  if (!b) {
    const canvas = makeCanvas(gw, gh);
    b = {
      gw, gh, sand: new Float32Array(gw * gh), lit: new Float32Array(gw * gh), canvas,
      image: (canvas.getContext("2d") as CanvasRenderingContext2D).createImageData(gw, gh),
      glow: makeCanvas(Math.max(1, gw >> 2), Math.max(1, gh >> 2)),
    };
    buffers.set(key, b);
    if (buffers.size > 4) buffers.delete(buffers.keys().next().value!);
  }
  return b;
}

/** Adds weight to the four pixels around (x, y), so grains glide between pixels instead of jumping. */
function splat(buf: Float32Array, gw: number, gh: number, x: number, y: number, w: number): void {
  const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5);
  if (x0 < -1 || y0 < -1 || x0 >= gw || y0 >= gh) return;
  const fx = x - 0.5 - x0, fy = y - 0.5 - y0;
  const a = (1 - fx) * (1 - fy) * w, b = fx * (1 - fy) * w, c = (1 - fx) * fy * w, d = fx * fy * w;
  if (y0 >= 0) {
    if (x0 >= 0) buf[y0 * gw + x0] += a;
    if (x0 + 1 < gw) buf[y0 * gw + x0 + 1] += b;
  }
  if (y0 + 1 < gh) {
    if (x0 >= 0) buf[(y0 + 1) * gw + x0] += c;
    if (x0 + 1 < gw) buf[(y0 + 1) * gw + x0 + 1] += d;
  }
}

/** Fraction 0..1 of the way from the old figure to the new for a grain this far from the middle. */
function settling(since: number, dist: number): number {
  return clamp((since - dist * SPREAD) / TRANSITION);
}

/** Ease with a little overshoot, as sand skids past its line and slides back. */
function skid(p: number): number {
  const c = 1.4;
  const q = p - 1;
  return 1 + (c + 1) * q * q * q + c * q * q;
}

function drawPlate(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, env: { intro: number; outro: number }): void {
  const { width: W, height: H, features: f } = frame;
  const loop = frame.preset.loop;
  const d = drive(frame);
  const motion = Number(frame.params.motion ?? 0.6);
  const density = Number(frame.params.density ?? 1);
  const scale = drawScale(ctx);
  const gw = Math.round(W * scale), gh = Math.round(H * scale);
  const count = Math.min(MAX_GRAINS, Math.round(BASE_GRAINS * density * Math.max(0.3, scale * scale * 1.6)));
  const buf = buffersFor(gw, gh);
  buf.sand.fill(0);
  buf.lit.fill(0);
  const g = grains();
  const aspect = W / H;
  const unit = Math.min(W, H);
  const ox = W / 2 - unit / 2, oy = H / 2 - unit / 2;

  // Which figure the plate is in, and the one it is leaving.
  const list = figureEvents(frame.track, frame.beats, Number(frame.params.complexity ?? 0.5));
  const clock = clockFor(frame);
  const music = musicClock(frame);
  // The music moves each figure through its morph: slowly on its own, and toward the low end or the top as they lead.
  const morph = (e: Event) => clamp(e.bias + 0.4 * Math.sin(music.t * music.speed(TAU / 17)) + 0.7 * (d.bass - d.highs) * motion, -1, 1);
  let cur: Shape, prev: Shape | null, since: number;
  if (loop) {
    // A loop shakes once into the next figure and back, ending as it began.
    const e = eventAt(list, frame.range.start);
    const ea = list[e];
    const next = list.slice(e + 1).find((x) => x.mode !== ea.mode) ?? { ...ea, mode: MODES[(MODES.indexOf(ea.mode) + 5) % MODES.length] };
    const a = shapeOf(ea.mode, morph(ea), aspect), b = shapeOf(next.mode, morph(next), aspect);
    const t1 = frame.duration * 0.22, t2 = frame.duration * 0.62;
    if (frame.local < t2) { cur = b; prev = a; since = frame.local - t1; } else { cur = a; prev = b; since = frame.local - t2; }
    if (since < 0) { cur = a; prev = null; since = 99; }
  } else {
    const e = eventAt(list, frame.t);
    cur = shapeOf(list[e].mode, morph(list[e]), aspect);
    since = frame.t - list[e].time;
    prev = e > 0 && since < TRANSITION + SPREAD ? shapeOf(list[e - 1].mode, morph(list[e - 1]), aspect) : null;
    // The section starts with sand scattered over the plate, settling as the music comes in.
    if (frame.preset.intro && frame.local < since) { prev = null; since = frame.local; }
  }
  const intro = frame.preset.intro && !loop;
  const scatterIn = intro ? 1 - clamp(frame.local / 2.4) : 0;
  const scatterOut = intro ? clamp((frame.local - (frame.duration - 2.2)) / 2.2) : 0;

  const shake = unit * (0.0009 + 0.0055 * d.bass * motion + 0.003 * f.level * motion);
  // Each kick drum makes the sand hop; without drums the plate only buzzes.
  const hop = 1 + 0.016 * f.kick * motion;
  const layout = lyricLayout(frame);
  const { now, before } = pours(frame, layout);
  const s = scale;

  for (let i = 0; i < count; i++) {
    const bx = ox + ((g.bx[i] - 0.5) * (aspect >= 1 ? aspect : 1) + 0.5) * unit;
    const by = oy + ((g.by[i] - 0.5) * (aspect >= 1 ? 1 : 1 / aspect) + 0.5) * unit;
    const ca = cur.a, cb = cur.b, cf = cur.f;
    let x = ox + (ca.x[i] + (cb.x[i] - ca.x[i]) * cf) * unit, y = oy + (ca.y[i] + (cb.y[i] - ca.y[i]) * cf) * unit;
    let loose = cf < 0.5 ? ca.loose[i] : cb.loose[i];
    let fly = 0;
    if (prev) {
      const dist = Math.hypot(x - W / 2, y - H / 2) / (unit * 0.75);
      const p = settling(since, dist);
      if (p < 1) {
        const pa = prev.a, pb = prev.b, pf = prev.f;
        const px = ox + (pa.x[i] + (pb.x[i] - pa.x[i]) * pf) * unit, py = oy + (pa.y[i] + (pb.y[i] - pa.y[i]) * pf) * unit;
        const e = skid(p);
        // Thrown off the old line, the grain arcs across before it lands.
        const arc = Math.sin(Math.PI * clamp(p)) * unit * 0.035 * (0.6 + d.bass);
        x = px + (x - px) * e + Math.cos(g.ang[i]) * arc;
        y = py + (y - py) * e + Math.sin(g.ang[i]) * arc;
        fly = Math.sin(Math.PI * clamp(p));
        if (p < 0.5) loose = pf < 0.5 ? pa.loose[i] : pb.loose[i];
      }
    }
    const scatter = Math.max(scatterIn, scatterOut);
    if (scatter > 0) {
      const e = ease(scatter);
      x += (bx - x) * e; y += (by - y) * e;
    }
    // Lyric lines draw grains off the plate into their letters, in the order they're sung.
    let inText = 0;
    if (now || before) {
      const lr = g.lyric[i];
      const take = (pour: Pour | null): { x: number; y: number; w: number } | null => {
        if (!pour || lr >= pour.share) return null;
        const k = Math.min(pour.mask.count - 1, Math.floor(g.pick[i] * pour.mask.count));
        const arrive = pour.start - 0.15 + pour.mask.order[k] * pour.sung;
        const w = ease(clamp((frame.t - arrive) / 0.55)) * (1 - ease(clamp((frame.t - pour.leave) / 0.6)));
        return w > 0 ? { x: pour.mask.x[k] + g.jx[i] * MASK_CELL, y: pour.mask.y[k] + g.jy[i] * MASK_CELL, w } : null;
      };
      const a = take(before), b = take(now);
      let tx = x, ty = y;
      if (a && (!b || b.w < 1)) {
        // The line before lets go of its sand as the new one is sung.
        const held = a.w * (1 - ease(clamp((frame.t - (now ? now.start : 0)) / 0.5)));
        tx += (a.x - tx) * held; ty += (a.y - ty) * held;
        inText = held;
      }
      if (b) {
        const lift = Math.sin(Math.PI * b.w) * unit * 0.02;
        tx += (b.x - tx) * b.w + Math.cos(g.ang[i]) * lift;
        ty += (b.y - ty) * b.w + Math.sin(g.ang[i]) * lift;
        inText = Math.max(inText, b.w);
        fly = Math.max(fly, Math.sin(Math.PI * b.w) * 0.8);
      }
      x = tx; y = ty;
    }
    // The plate buzzes with the low end; sand in letters holds stiller so the words read.
    const amp = shake * (1 - 0.75 * inText) * (loose ? 2.2 : 1);
    const wob = Math.sin(clock.t * clock.speed(g.freq[i]) + g.phase[i]) * amp;
    x = W / 2 + (x - W / 2) * hop + Math.cos(g.ang[i]) * wob;
    y = H / 2 + (y - H / 2) * hop + Math.sin(g.ang[i]) * wob;
    const weight = (loose ? 0.45 : 1) * g.size[i] * (1 + 1.3 * inText);
    splat(buf.sand, gw, gh, x * s, y * s, weight);
    if (fly > 0.02 || inText > 0.02) splat(buf.lit, gw, gh, x * s, y * s, weight * Math.max(fly, inText * 0.7));
  }

  // Fine dust above the plate, glinting with the highs.
  const dust = Math.round(1400 * Math.max(0.3, s * s * 1.6));
  const dr = prng(99);
  const glint = d.highs * motion;
  if (glint > 0.03) {
    for (let k = 0; k < dust; k++) {
      const x0 = dr() * W, y0 = dr() * H, ph = dr() * TAU, sp = 0.4 + dr();
      const tw = Math.sin(clock.t * clock.speed(TAU * 0.7 * sp) + ph);
      if (tw < 0.6) continue;
      const drift = Math.sin(clock.t * clock.speed(TAU * 0.05) + ph) * unit * 0.02;
      splat(buf.lit, gw, gh, (x0 + drift) * s, (y0 - drift) * s, (tw - 0.6) * 2.5 * glint);
    }
  }

  shade(buf, pal, d, f.level, env.intro);
  const bctx = buf.glow.getContext("2d") as CanvasRenderingContext2D;
  bctx.clearRect(0, 0, buf.glow.width, buf.glow.height);
  bctx.imageSmoothingEnabled = true;
  bctx.drawImage(buf.canvas as CanvasImageSource, 0, 0, buf.glow.width, buf.glow.height);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(buf.canvas as CanvasImageSource, 0, 0, W, H);
  // Dense sand and flying grains bloom a little: a cheap glow from a quarter-size copy.
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = 0.22 + 0.3 * f.kick * motion;
  ctx.drawImage(buf.glow as CanvasImageSource, 0, 0, W, H);
  ctx.restore();
}

/** Turns grain counts into colour: a dark plate, sand lit from the upper left, hot where it piles up. */
const bases = new Map<string, { rgb: Float32Array; light: Float32Array }>();

/** The bare plate and how strongly the light falls on each pixel; fixed for a size and palette. */
function plateBase(gw: number, gh: number, pal: Palette): { rgb: Float32Array; light: Float32Array } {
  const key = `${gw}x${gh}|${pal.deep.join()}|${pal.accents[0].join()}`;
  const hit = bases.get(key);
  if (hit) return hit;
  const rgb = new Float32Array(gw * gh * 3), light = new Float32Array(gw * gh);
  const plate: RGB = mixRGB(pal.deep, [0, 0, 0], 0.35);
  const plateLit: RGB = mixRGB(pal.deep, pal.accents[0], 0.14);
  for (let y = 0; y < gh; y++) {
    const vy = y / gh;
    for (let x = 0; x < gw; x++) {
      const vx = x / gw, i = y * gw + x;
      light[i] = 1.15 - 0.4 * (vx * 0.45 + vy * 0.55);
      const cx = vx - 0.5, cy = (vy - 0.5) * (gh / gw);
      const pool = Math.max(0, 1 - Math.sqrt(cx * cx + cy * cy) * 1.6) ** 1.5;
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = plate[c] + (plateLit[c] - plate[c]) * pool;
    }
  }
  bases.set(key, { rgb, light });
  if (bases.size > 4) bases.delete(bases.keys().next().value!);
  return { rgb, light };
}

function shade(buf: Buffers, pal: Palette, d: { bass: number; hit: number }, level: number, intro: number): void {
  const { gw, gh, sand, lit, image } = buf;
  const data = image.data;
  const base = plateBase(gw, gh, pal);
  const lift = 0.85 + 0.3 * level;
  const sandRGB: RGB = mixRGB(pal.accents[0], pal.light, 0.6);
  const hot: RGB = mixRGB(pal.light, [255, 255, 255], 0.35);
  const fly: RGB = mixRGB(pal.accents[1 % pal.accents.length], pal.light, 0.4);
  // One sand grain spans about a pixel; the tone curve saturates so piles read as solid lines.
  const gain = 1.5 * intro;
  const { rgb, light } = base;
  const n = gw * gh;
  for (let i = 0; i < n; i++) {
    {
      let r = rgb[i * 3] * lift, g = rgb[i * 3 + 1] * lift, b = rgb[i * 3 + 2] * lift;
      const s = sand[i];
      if (s > 0) {
        const t = Math.min(1, (1 - Math.exp(-s * gain)) * light[i]);
        r += (sandRGB[0] - r) * t; g += (sandRGB[1] - g) * t; b += (sandRGB[2] - b) * t;
        const heat = clamp((s - 2.2) / 5) * (0.6 + 0.4 * d.bass);
        r += (hot[0] - r) * heat; g += (hot[1] - g) * heat; b += (hot[2] - b) * heat;
      }
      const l = lit[i];
      if (l > 0) {
        const t = clamp(l * 0.6);
        r += (fly[0] - r) * t; g += (fly[1] - g) * t; b += (fly[2] - b) * t;
      }
      const k = i * 4;
      data[k] = r; data[k + 1] = g; data[k + 2] = b; data[k + 3] = 255;
    }
  }
  (buf.canvas.getContext("2d") as CanvasRenderingContext2D).putImageData(image, 0, 0);
}

/** Where lyrics are poured: the middle of the frame, large. */
function lyricLayout(frame: Frame): { cx: number; cy: number; maxW: number; size: number } {
  const { width: W, height: H, safeArea: s } = frame;
  const wide = W > H;
  return wide
    ? { cx: W / 2, cy: H * 0.5, maxW: W * 0.72, size: H * 0.16 }
    : { cx: W / 2, cy: s.y + s.h * 0.5, maxW: W * 0.86, size: W * 0.15 };
}

/** Lyrics as plain type, for when the sand is left to the figures. */
function drawPlainLyric(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, alpha: number): void {
  const lyric = frame.lyric;
  if (!lyric || !lyric.text.trim()) return;
  const { width: W, height: H, safeArea: s } = frame;
  const wide = W > H;
  const scale = wide ? H / 1080 : W / 1080;
  const text = isBacking(lyric.text) ? lyric.text.trim().slice(1, -1) : lyric.text;
  const size = Math.round((wide ? 54 : 58) * scale);
  const a = ease(clamp((frame.t - lyric.start) / 0.4)) * alpha;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.font = ARABIC.test(text) ? `700 ${size}px ${ARABIC_SAND}` : `600 ${size}px ${LYRIC_FONT}`;
  ctx.textAlign = "center";
  ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.6), 1);
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 18 * scale;
  ctx.fillText(text, W / 2, wide ? H * 0.88 : s.y + s.h * 0.86, W * 0.86);
  ctx.restore();
}

export const resonance: Style = {
  id: "resonance",
  name: "Resonance",
  description: "Sand on a vibrating plate, shaken into a new Chladni figure by every chord and morphing with the music, buzzing with the bass and hopping on each kick drum. Lyrics are poured in sand as they're sung.",
  usesArt: false,
  params: [
    ...paletteParams(GOLD),
    { key: "complexity", label: "Figure detail", kind: "range", min: 0, max: 1, step: 0.05, default: 0.5 },
    { key: "density", label: "Sand", kind: "range", min: 0.4, max: 1.3, step: 0.05, default: 1 },
    { key: "motion", label: "Vibration", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.3 },
    { key: "sandLyrics", label: "Pour lyrics in sand", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, GOLD);
    const env = envelope(frame);
    const { width: W, height: H, safeArea: s } = frame;
    const wide = W > H;
    const scale = wide ? H / 1080 : W / 1080;
    ctx.save();
    drawPlate(ctx, frame, pal, env);
    if (frame.preset.text && frame.params.showText !== false && (frame.title || frame.artist)) {
      const size = Math.round(26 * scale);
      ctx.globalAlpha = env.text * 0.85;
      ctx.textAlign = "center";
      ctx.fillStyle = rgba(mixRGB(pal.light, [255, 255, 255], 0.6), 1);
      ctx.letterSpacing = `${Math.round(size * 0.34)}px`;
      ctx.font = displayFont(frame.title, 700, size);
      ctx.fillText([frame.title, frame.artist].filter(Boolean).join("  ·  ").toUpperCase(), W / 2, wide ? H * 0.08 : s.y - 30 * scale);
      ctx.letterSpacing = "0px";
      ctx.globalAlpha = 1;
    }
    if (frame.params.sandLyrics === false) drawPlainLyric(ctx, frame, pal, env.text);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
