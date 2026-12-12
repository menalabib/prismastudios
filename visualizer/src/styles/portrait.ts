import { ease } from "../brand";
import type { FeatureTrack, Frame, Range, Style } from "../types";
import { ARABIC, TAU, clamp, drawScale, envelope, isBacking, prng } from "./common";
import { chosenPalette, makeCanvas, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

// The song paints itself: each section of it paints its own canvas, strokes following an
// invisible current that the music bends. The finished canvases are hung side by side, and
// the last frame is the whole wall: a series of paintings of one song.

const DUSK = 2;
const GROW = 0.6;             // seconds a stroke takes to draw itself
const CELL = 0.0025;          // the grid strokes keep their distance on, as a share of the width
const STEP = 0.0035;          // length of one step along a stroke, as a share of the width
const CHECKPOINT = 10;        // seconds of painting between saved copies, for jumping back in the preview
const FIELD = 96;             // cells across the current's grid
const SERIF = `Didot, "Bodoni 72", Georgia, serif`;
const MONO = `Menlo, monospace`;
const NASKH = `"Geeza Pro", "Noto Kufi Arabic", serif`;

type Canvas = ReturnType<typeof makeCanvas>;

/* ---------- the current ---------- */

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

/**
 * A canvas's own current, as a grid of angles looked up between cells. Canvases take turns
 * between three kinds: a meandering flow, a slow whirl round a point, and long waves.
 */
function baseField(aspect: number, seed: number, kind: number): { gw: number; gh: number; angle: Float32Array } {
  const gw = FIELD, gh = Math.ceil(FIELD / aspect);
  const angle = new Float32Array(gw * gh);
  const ox = seed * 17.3, oy = seed * 9.1;
  const r = prng(seed * 7 + 3);
  const ex = 0.3 + 0.4 * r(), ey = (0.3 + 0.4 * r()) / aspect, turn = r() < 0.5 ? 1 : -1;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const u = (x / gw) * 1.3 + ox, v = (y / gw) * 1.3 + oy;
      const n = noise(u, v) * 0.75 + noise(u * 2.3 + 3, v * 2.3) * 0.25;
      let a: number;
      if (kind === 1) a = Math.atan2(y / gw - ey, x / gw - ex) + turn * (Math.PI / 2 + 0.35) + (n - 0.5) * 1.6;
      else if (kind === 2) a = 0.8 * Math.sin((y / gw) * 4.2 + n * 3) + (n - 0.5) * 0.9 + (turn > 0 ? 0 : Math.PI / 2);
      else a = (n - 0.5) * TAU * 1.1;
      angle[y * gw + x] = a;
    }
  }
  return { gw, gh, angle };
}

function fieldAt(f: { gw: number; gh: number; angle: Float32Array }, x: number, y: number): number {
  const fx = clamp(x * f.gw, 0, f.gw - 1.001), fy = clamp(y * f.gw, 0, f.gh - 1.001);
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  // Neighbours are taken the short way round from the first, so a whirl's angles blend across their wrap.
  const near = (v: number, to: number) => v - TAU * Math.round((v - to) / TAU);
  const a = f.angle[iy * f.gw + ix], b = near(f.angle[iy * f.gw + ix + 1], a);
  const c = near(f.angle[(iy + 1) * f.gw + ix], a), d = near(f.angle[(iy + 1) * f.gw + ix + 1], a);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}

/* ---------- planning the painting ---------- */

/** One stroke: when it starts, its path (x as a share of the width, y of the width too), width and colour. */
interface Stroke { birth: number; pts: Float32Array; width: number; colour: number; tone: number }

interface Painting { strokes: Stroke[]; seed: number }

const paintings = new WeakMap<FeatureTrack, Map<string, Painting>>();

function chordIndexAt(track: FeatureTrack, t: number): number {
  let lo = 0, hi = track.chords.length - 1, found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (track.chords[mid].time <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/**
 * Plans every stroke of the painting for a stretch of the song: when each is born, and the
 * path it takes through the current as the music bends it, stopping short of strokes that
 * are already there.
 */
function plan(track: FeatureTrack, beats: number[], range: Range, aspect: number, density: number, length: number, panel: number): Painting {
  let byKey = paintings.get(track);
  if (!byKey) { byKey = new Map(); paintings.set(track, byKey); }
  const key = `${range.start}|${range.end}|${aspect.toFixed(3)}|${density}|${length}|${panel}`;
  const cached = byKey.get(key);
  if (cached) return cached;

  const seed = (Math.round(track.duration * 1000) % 997) + panel * 101;
  const rand = prng(seed * 31 + 5);
  const field = baseField(aspect, seed, panel % 3);
  const cols = Math.ceil(1 / CELL), rows = Math.ceil(1 / aspect / CELL);
  const owner = new Int32Array(cols * rows).fill(-1);
  let filled = 0;
  const heightU = 1 / aspect;
  const fps = track.fps;
  const strokes: Stroke[] = [];
  let budget = 0;
  let beat = beats.findIndex((b) => b >= range.start);
  if (beat < 0) beat = beats.length;
  /** Whether a stroke may pass (x, y): no other stroke within r cells. */
  const free = (x: number, y: number, r: number, id: number): boolean => {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return true;
    for (let dy = -r; dy <= r; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= rows) continue;
      for (let dx = -r; dx <= r; dx++) {
        const xx = cx + dx;
        if (xx < 0 || xx >= cols) continue;
        const o = owner[yy * cols + xx];
        if (o >= 0 && o !== id) return false;
      }
    }
    return true;
  };
  const mark = (x: number, y: number, r: number, id: number) => {
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = cx + dx, yy = cy + dy;
      if (xx < 0 || yy < 0 || xx >= cols || yy >= rows) continue;
      const k = yy * cols + xx;
      if (owner[k] < 0) { owner[k] = id; filled++; }
    }
  };

  const i0 = Math.floor(range.start * fps), i1 = Math.min(track.frameCount, Math.ceil(range.end * fps));
  for (let i = i0; i < i1; i++) {
    const t = i / fps;
    const level = track.level[i];
    const bass = clamp(track.bands[0][i] * 0.65 + track.bands[1][i] * 0.45);
    const mids = clamp((track.bands[2][i] + track.bands[3][i]) * 0.6);
    const highs = clamp((track.bands[4][i] + track.bands[5][i]) * 0.6);
    // Quiet passages paint a few careful lines; loud ones flood the canvas; every beat adds a cluster.
    budget += (density * (2 + 18 * level ** 1.5)) / fps;
    let cluster: [number, number] | null = null;
    while (beat < beats.length && beats[beat] <= t) {
      budget += density * (1 + 3 * bass);
      cluster = [rand(), rand() * heightU];
      beat++;
    }
    const chord = chordIndexAt(track, t);
    // As a painter does: broad, widely spaced strokes first, then finer ones into the gaps,
    // paced over the canvas's time so there is still paper left to paint near its end.
    const share = filled / (cols * rows);
    const p = (t - range.start) / Math.max(1, range.end - range.start);
    const gap = Math.min(share < 0.18 ? 3 : share < 0.4 ? 2 : 1, p < 0.35 ? 3 : p < 0.7 ? 2 : 1);
    while (budget >= 1) {
      budget -= 1;
      const id = strokes.length;
      // Start where the paper is free: near the beat's cluster, or anywhere.
      let sx = 0, sy = 0, found = false;
      for (let attempt = 0; attempt < 14 && !found; attempt++) {
        if (cluster && attempt < 5) { sx = cluster[0] + (rand() - 0.5) * 0.3; sy = cluster[1] + (rand() - 0.5) * 0.3; }
        else { sx = rand(); sy = rand() * heightU; }
        if (sx >= 0 && sx <= 1 && sy >= 0 && sy <= heightU && free(sx, sy, gap, id)) found = true;
      }
      if (!found) continue;
      // The low end swells the current, the middle twists it, each chord turns it a little.
      const swell = 0.7 * bass, twist = 0.6 * mids, turn = chord * 0.22;
      const steps = Math.round((80 + 420 * (1 - 0.7 * highs)) * length * (0.6 + 0.8 * rand()));
      const width = Math.min(gap * 2 * CELL * 0.8, (0.0016 + 0.0062 * bass ** 1.2) * (0.75 + rand() * 0.5) * (gap / 2.2 + 0.4));
      const markR = Math.max(0, Math.floor(width / 2 / CELL));
      // Traced both ways from where it starts, so curves run their natural length.
      const trace = (dir: number): number[] => {
        const out: number[] = [];
        let x = sx, y = sy;
        for (let k = 0; k < steps / 2; k++) {
          const a = fieldAt(field, x, y) + turn + swell * Math.sin(TAU * (x * 0.5 + y * 0.35) + t * 0.05) + twist * (x - 0.5) * (y - heightU / 2) * 2;
          x += Math.cos(a) * STEP * dir;
          y += Math.sin(a) * STEP * dir;
          if (x < -0.02 || x > 1.02 || y < -0.02 || y > heightU + 0.02 || !free(x, y, gap, id)) break;
          out.push(x, y);
          mark(x, y, markR, id);
        }
        return out;
      };
      mark(sx, sy, markR, id);
      const fwd = trace(1), back = trace(-1);
      const pts: number[] = [];
      for (let k = back.length - 2; k >= 0; k -= 2) pts.push(back[k], back[k + 1]);
      pts.push(sx, sy, ...fwd);
      if (pts.length < (gap === 1 ? 40 : 20)) continue;
      strokes.push({
        birth: t + rand() / fps,
        pts: Float32Array.from(pts),
        width,
        colour: chord + panel * 2 + (rand() < 0.3 ? 1 : 0),
        tone: level,
      });
    }
  }
  strokes.sort((a, b) => a.birth - b.birth);
  const painting = { strokes, seed };
  byKey.set(key, painting);
  if (byKey.size > 40) byKey.delete(byKey.keys().next().value!);
  return painting;
}

/* ---------- the gallery ---------- */

const SECTION_MIN = 16;  // seconds: the shortest stretch that gets a canvas of its own
const SECTION_MAX = 38;  // seconds: the longest
const MOVE = 2.8;        // seconds the camera takes to move from one canvas to the next
const GAP = 0.14;        // space between hung canvases, as a share of a canvas

const sectionCache = new WeakMap<FeatureTrack, Map<string, Range[]>>();

/**
 * The song cut into stretches that each get a canvas: cuts fall on bars where the loudness or
 * the harmony changes most, between SECTION_MIN and SECTION_MAX seconds apart.
 */
function sectionsOf(track: FeatureTrack, beats: number[], range: Range): Range[] {
  let byKey = sectionCache.get(track);
  if (!byKey) { byKey = new Map(); sectionCache.set(track, byKey); }
  const key = `${range.start}|${range.end}|${beats.length}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const fps = track.fps;
  const mean = (a: number, b: number) => {
    const i0 = Math.max(0, Math.floor(a * fps)), i1 = Math.min(track.frameCount, Math.ceil(b * fps));
    let lv = 0;
    const c = new Float64Array(12);
    for (let i = i0; i < i1; i++) { lv += track.level[i]; for (let p = 0; p < 12; p++) c[p] += track.chroma[i * 12 + p]; }
    const n = Math.max(1, i1 - i0);
    return { level: lv / n, chroma: Array.from(c, (v) => v / n) };
  };
  const novelty = (t: number) => {
    const a = mean(t - 6, t), b = mean(t, t + 6);
    let dot = 0, na = 0, nb = 0;
    for (let p = 0; p < 12; p++) { dot += a.chroma[p] * b.chroma[p]; na += a.chroma[p] ** 2; nb += b.chroma[p] ** 2; }
    return Math.abs(b.level - a.level) * 2 + (1 - dot / (Math.sqrt(na * nb) || 1)) * 1.5;
  };
  const beat = track.bpm > 0 ? 60 / track.bpm : 0.5;
  const bars = beats.length ? beats.filter((_, i) => i % 4 === 0) : Array.from({ length: Math.ceil(track.duration / (beat * 4)) }, (_, i) => i * beat * 4);
  const out: Range[] = [];
  let cur = range.start;
  while (range.end - cur > SECTION_MAX) {
    const options = bars.filter((b) => b - cur >= SECTION_MIN && b - cur <= SECTION_MAX && range.end - b >= SECTION_MIN);
    if (!options.length) break;
    let best = options[0], score = -Infinity;
    for (const b of options) {
      const v = novelty(b) - 0.004 * Math.abs(b - cur - 26);
      if (v > score) { score = v; best = b; }
    }
    out.push({ start: cur, end: best });
    cur = best;
  }
  out.push({ start: cur, end: range.end });
  byKey.set(key, out);
  return out;
}

/** Where each canvas hangs on the wall, in frame-sized units, and how far back the camera stands to see them all. */
interface Wall { cols: number; rows: number; fit: number; at(i: number): { x: number; y: number } }

function wallFor(n: number, room: number): Wall {
  let best = { cols: 1, rows: n, fit: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const fit = Math.min(0.9 / (cols + (cols - 1) * GAP), room / (rows + (rows - 1) * GAP));
    if (fit > best.fit) best = { cols, rows, fit };
  }
  return { ...best, at: (i) => ({ x: (i % best.cols) * (1 + GAP), y: Math.floor(i / best.cols) * (1 + GAP) }) };
}

/** The camera: the wall point at the frame's centre (in canvas units) and the scale a canvas is shown at. */
interface Camera { x: number; y: number; s: number }

function smooth(u: number): number {
  const c = clamp(u);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/**
 * The camera on a canvas while it's painted, easing slowly closer as it fills; between canvases
 * it draws back to show the finished one hung beside the fresh one, then moves in; at the end
 * it stands back to show the whole wall.
 */
function cameraAt(t: number, sections: Range[], wall: Wall, end: boolean, fitAll: number, wallCentre: { x: number; y: number }): Camera {
  const on = (i: number, at: number): Camera => {
    const p = wall.at(i), sec = sections[i];
    const push = 1 + 0.1 * smooth((at - sec.start) / (sec.end - sec.start));
    return { x: p.x + 0.5, y: p.y + 0.5, s: push };
  };
  let i = sections.findIndex((sec) => t < sec.end);
  if (i < 0) i = sections.length - 1;
  let cam = on(i, t);
  // The move from the canvas before: it starts a little before this canvas does.
  if (i > 0) {
    const b = sections[i].start, u = (t - (b - 0.6)) / MOVE;
    if (u < 1) {
      const from = on(i - 1, Math.min(t, sections[i - 1].end)), to = on(i, Math.max(t, b));
      const pa = wall.at(i - 1), pb = wall.at(i);
      const need = Math.min(0.9 / (Math.abs(pa.x - pb.x) + 1), 0.9 / (Math.abs(pa.y - pb.y) + 1));
      const e = smooth(u), base = from.s + (to.s - from.s) * e;
      cam = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, s: base * Math.pow(need / base, Math.sin(Math.PI * clamp(u)) ** 0.8) };
    }
  }
  if (end) {
    const last = sections[sections.length - 1];
    const u = (t - (last.end - 5)) / 3.4;
    if (u > 0) {
      const e = smooth(u);
      cam = { x: cam.x + (wallCentre.x - cam.x) * e, y: cam.y + (wallCentre.y - cam.y) * e, s: Math.exp(Math.log(cam.s) + (Math.log(fitAll) - Math.log(cam.s)) * e) };
    }
  }
  return cam;
}

/* ---------- drawing ---------- */

interface Look { paper: RGB; inks: RGB[]; dark: boolean }

function lookOf(pal: Palette, paper: number): Look {
  if (paper === 1) {
    return { paper: mixRGB(pal.deep, [0, 0, 0], 0.55), inks: pal.accents.map((a) => mixRGB(a, pal.light, 0.15)), dark: true };
  }
  // On cream, the palette deepens a little so fine lines still read.
  return { paper: [238, 231, 218], inks: pal.accents.map((a) => mixRGB(a, [20, 16, 24], 0.22)), dark: false };
}

function inkOf(look: Look, s: Stroke): RGB {
  const c = look.inks[s.colour % look.inks.length];
  // Quiet passages paint in softer, greyer ink; loud ones in the full colour.
  const soft = look.dark ? mixRGB(c, look.paper, 0.45) : mixRGB(c, [90, 84, 92], 0.5);
  return mixRGB(soft, c, clamp(s.tone * 1.6));
}

/** Draws a stroke's first share (0..1) of its path, in frame pixels. */
function drawStroke(g: CanvasRenderingContext2D, s: Stroke, W: number, look: Look, share = 1, alpha = 1): void {
  const n = s.pts.length / 2;
  const upto = Math.max(2, Math.floor(n * share));
  g.strokeStyle = rgba(inkOf(look, s), 0.88 * alpha);
  g.lineWidth = Math.max(0.6, s.width * W);
  g.beginPath();
  g.moveTo(s.pts[0] * W, s.pts[1] * W);
  for (let i = 1; i < upto; i++) g.lineTo(s.pts[i * 2] * W, s.pts[i * 2 + 1] * W);
  g.stroke();
}

/** The painting so far, kept between frames, with copies saved along the way to jump back to. */
interface Layer { canvas: Canvas; key: string; painted: number; saves: { count: number; canvas: Canvas }[] }

const layers = new Map<string, Layer>();

let paperTile: Canvas | null = null;

/** A static paper texture: fine fibres and tooth, laid over the painting at low strength. */
function paperTexture(): Canvas {
  if (paperTile) return paperTile;
  const size = 256;
  const c = makeCanvas(size, size);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  const img = g.createImageData(size, size);
  const r = prng(808);
  for (let i = 0; i < size * size; i++) {
    const x = i % size, y = Math.floor(i / size);
    const fibre = noise(x * 0.05, y * 0.6) * 0.5 + noise(x * 0.4, y * 0.03) * 0.3;
    const v = 128 + (r() - 0.5) * 50 + (fibre - 0.4) * 60;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  paperTile = c;
  return c;
}

function freshLayer(w: number, h: number, look: Look): Canvas {
  const c = makeCanvas(w, h);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.fillStyle = rgba(look.paper, 1);
  g.fillRect(0, 0, w, h);
  return c;
}

function copyOf(src: Canvas): Canvas {
  const c = makeCanvas(src.width, src.height);
  (c.getContext("2d") as CanvasRenderingContext2D).drawImage(src as CanvasImageSource, 0, 0);
  return c;
}

/**
 * The layer with every stroke that has finished by t. It's painted on from where it got to,
 * so playing through costs only the new strokes; jumping back restores the nearest saved copy.
 */
function layerAt(painting: Painting, done: number, w: number, h: number, W: number, look: Look, keep: boolean, key: string, panel: number): Canvas {
  const id = `${w}x${h}|${panel}`;
  let layer = layers.get(id);
  if (!layer || layer.key !== key) {
    layer = { canvas: freshLayer(w, h, look), key, painted: 0, saves: [] };
    layers.set(id, layer);
    if (layers.size > 24) layers.delete(layers.keys().next().value!);
  }
  if (done < layer.painted) {
    const save = [...layer.saves].reverse().find((s) => s.count <= done);
    const g = layer.canvas.getContext("2d") as CanvasRenderingContext2D;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (save) { g.drawImage(save.canvas as CanvasImageSource, 0, 0); layer.painted = save.count; }
    else { g.fillStyle = rgba(look.paper, 1); g.fillRect(0, 0, w, h); layer.painted = 0; }
  }
  if (done > layer.painted) {
    const g = layer.canvas.getContext("2d") as CanvasRenderingContext2D;
    const k = w / W;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.lineCap = "round";
    g.lineJoin = "round";
    const strokes = painting.strokes;
    for (let i = layer.painted; i < done; i++) {
      drawStroke(g, strokes[i], W, look);
      // In the preview, a copy every few seconds of painting makes scrubbing back cheap.
      const last = layer.saves[layer.saves.length - 1];
      if (keep && strokes[i].birth - (last ? strokes[last.count - 1].birth : painting.strokes[0].birth) >= CHECKPOINT) {
        layer.painted = i + 1;
        layer.saves.push({ count: i + 1, canvas: copyOf(layer.canvas) });
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    layer.painted = done;
  }
  return layer.canvas;
}

/** How many strokes have finished drawing by song time t: strokes are sorted by birth, so it's a prefix. */
function finishedBy(strokes: Stroke[], t: number): number {
  let lo = 0, hi = strokes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (strokes[mid].birth + GROW <= t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** A small gallery label under the finished painting. */
function drawLabel(ctx: CanvasRenderingContext2D, frame: Frame, look: Look, x: number, y: number, w: number, alpha: number, count: number, canvases: number): void {
  const scale = Math.min(frame.width, frame.height) / 1080;
  const ink: RGB = look.dark ? [236, 230, 220] : [30, 26, 32];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = rgba(ink, 0.92);
  ctx.font = `italic 400 ${Math.round(60 * scale)}px ${SERIF}`;
  ctx.fillText(frame.title || "Untitled", x, y);
  ctx.font = `500 ${Math.round(22 * scale)}px ${MONO}`;
  ctx.letterSpacing = `${Math.round(2 * scale)}px`;
  ctx.fillStyle = rgba(ink, 0.65);
  const mins = Math.floor(frame.duration / 60), secs = Math.round(frame.duration % 60);
  const facts = [frame.artist, canvases > 1 ? `${canvases} canvases` : "", `${count.toLocaleString("en-US")} strokes`, `${mins}:${String(secs).padStart(2, "0")}`].filter(Boolean).join("  ·  ").toUpperCase();
  ctx.fillText(facts, x, y + 48 * scale);
  ctx.fillText("SOUND ON PAPER", x, y + 80 * scale);
  ctx.fillStyle = rgba(ink, 0.35);
  ctx.fillRect(x, y - 84 * scale, Math.min(w, 120 * scale), Math.max(1, 1.5 * scale));
  ctx.restore();
}

/**
 * The line being sung, written across the painting word by word as if by pen, on a soft
 * halo of paper so it reads over the strokes; it lifts away when the line is done.
 */
function drawLyric(ctx: CanvasRenderingContext2D, frame: Frame, look: Look, alpha: number): void {
  const lyric = frame.lyric;
  if (!lyric || !lyric.text.trim()) return;
  const { width: W, height: H, safeArea: sa } = frame;
  const wide = W > H;
  const scale = Math.min(W, H) / 1080;
  const backing = isBacking(lyric.text);
  const text = backing ? lyric.text.trim().slice(1, -1) : lyric.text;
  const rtl = ARABIC.test(text);
  const px = Math.round((wide ? 84 : 96) * scale * (backing ? 0.75 : 1));
  ctx.save();
  ctx.font = rtl ? `700 ${px}px ${NASKH}` : `italic 700 ${px}px ${SERIF}`;
  const maxW = (wide ? 0.62 : 0.84) * W;
  const words = text.split(/\s+/).filter(Boolean);
  const rows: string[][] = [];
  let row: string[] = [];
  for (const w of words) {
    if (row.length && ctx.measureText([...row, w].join(" ")).width > maxW) { rows.push(row); row = []; }
    row.push(w);
  }
  if (row.length) rows.push(row);
  const sung = Math.max(0.6, Math.min((lyric.end - lyric.start) * 0.85, text.length * 0.075 + 0.4));
  const fade = 1 - ease(clamp((frame.t - (lyric.until - 0.5)) / 0.5));
  const lh = px * (rtl ? 1.6 : 1.3);
  const cy = wide ? H * 0.5 : sa.y + sa.h * 0.48;
  const ink: RGB = look.dark ? [240, 234, 224] : [28, 24, 30];
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.direction = "ltr";
  const space = ctx.measureText(" ").width;
  let at = 0;
  const total = text.length;
  rows.forEach((r, ri) => {
    const rw = ctx.measureText(r.join(" ")).width;
    let x = W / 2 - rw / 2;
    const y = cy + (ri - (rows.length - 1) / 2) * lh + px * 0.3;
    const offsets: number[] = [];
    r.reduce((o, w) => { offsets.push(o); return o + w.length + 1; }, at);
    for (const k of rtl ? r.map((_, i) => r.length - 1 - i) : r.map((_, i) => i)) {
      const w = r[k];
      const ww = ctx.measureText(w).width;
      const start = lyric.start + (offsets[k] / total) * sung;
      const p = clamp((frame.t - start) / 0.35);
      if (p > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(rtl ? x + ww + px * 0.3 - (ww + px * 0.6) * p : x - px * 0.3, y - px * 1.2, (ww + px * 0.6) * p, px * 1.8);
        ctx.clip();
        // The paper halo first, then the ink.
        ctx.shadowColor = rgba(look.paper, 0.95 * alpha * fade);
        ctx.shadowBlur = 22 * scale;
        ctx.fillStyle = rgba(look.paper, 0.6 * alpha * fade);
        for (let k = 0; k < 3; k++) ctx.fillText(w, x, y);
        ctx.shadowBlur = 0;
        ctx.fillStyle = rgba(ink, (backing ? 0.75 : 0.95) * alpha * fade);
        ctx.fillText(w, x, y);
        ctx.restore();
      }
      x += ww + space;
    }
    at += r.join(" ").length + 1;
  });
  ctx.restore();
}

function drawPainting(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette): void {
  const { width: W, height: H } = frame;
  const look = lookOf(pal, Number(frame.params.paper ?? 0));
  const density = Number(frame.params.density ?? 1), length = Number(frame.params.length ?? 1);
  const env = envelope(frame);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (frame.preset.loop) {
    // A loop paints and lets each stroke fade over the loop's length, so it ends as it began.
    const strokes = plan(frame.track, frame.beats, frame.range, W / H, density, length, 0).strokes;
    ctx.fillStyle = rgba(look.paper, 1);
    ctx.fillRect(0, 0, W, H);
    const L = frame.duration;
    for (const s of strokes) {
      const age = (((frame.local - (s.birth - frame.range.start)) % L) + L) % L;
      drawStroke(ctx, s, W, look, ease(clamp(age / GROW)), (1 - age / L) ** 0.7);
    }
  } else {
    const t = frame.t;
    const sections = sectionsOf(frame.track, frame.beats, frame.range);
    const paintings = sections.map((sec, i) => plan(frame.track, frame.beats, sec, W / H, density, length, i));
    const ending = frame.preset.intro;
    const labelled = ending && frame.preset.text && frame.params.label !== false && frame.params.showText !== false;
    const wall = wallFor(sections.length, labelled ? 0.72 : 0.9);
    const span = { x: wall.cols + (wall.cols - 1) * GAP, y: wall.rows + (wall.rows - 1) * GAP };
    // The wall is seen a little above centre at the end, leaving room for the label below.
    const centre = { x: span.x / 2, y: span.y / 2 + (labelled ? 0.11 / wall.fit : 0) };
    const cam = cameraAt(t, sections, wall, ending && sections.length > 0 && frame.duration > 12, wall.fit, centre);
    const toScreen = (x: number, y: number) => ({ x: W / 2 + (x - cam.x) * cam.s * W, y: H / 2 + (y - cam.y) * cam.s * H });
    const scale = drawScale(ctx);
    // A canvas sharp enough for the closest the camera gets to it.
    const w = Math.round(W * scale * 1.1), h = Math.round(H * scale * 1.1);
    ctx.fillStyle = rgba(look.dark ? [14, 13, 16] : [226, 221, 212], 1);
    ctx.fillRect(0, 0, W, H);
    let total = 0;
    sections.forEach((sec, i) => {
      // A canvas is hung as the camera arrives to paint it.
      if (t < sec.start - MOVE) return;
      const strokes = paintings[i].strokes;
      total += finishedBy(strokes, t);
      const p = wall.at(i), tl = toScreen(p.x, p.y);
      const cw = cam.s * W, ch = cam.s * H;
      if (tl.x > W || tl.y > H || tl.x + cw < 0 || tl.y + ch < 0) return;
      const done = finishedBy(strokes, t);
      const key = `${sec.start}|${sec.end}|${density}|${length}|${look.paper.join()}|${look.inks.map((c) => c.join()).join("/")}|${strokes.length}`;
      const layer = layerAt(paintings[i], done, w, h, W, look, scale < 0.75, key, i);
      ctx.save();
      if (cam.s < 0.995) {
        ctx.shadowColor = `rgba(0,0,0,${look.dark ? 0.6 : 0.3})`;
        ctx.shadowBlur = 40 * cam.s;
        ctx.shadowOffsetY = 14 * cam.s;
        ctx.fillStyle = rgba(look.paper, 1);
        ctx.fillRect(tl.x, tl.y, cw, ch);
        ctx.shadowColor = "transparent";
      }
      ctx.translate(tl.x, tl.y);
      ctx.scale(cam.s, cam.s);
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(layer as CanvasImageSource, 0, 0, W, H);
      // The strokes still being drawn, each a pen moving along its path.
      for (let k = done; k < strokes.length && strokes[k].birth <= t; k++) {
        drawStroke(ctx, strokes[k], W, look, ease(clamp((t - strokes[k].birth) / GROW)));
      }
      ctx.globalCompositeOperation = look.dark ? "screen" : "multiply";
      ctx.globalAlpha = look.dark ? 0.05 : 0.16;
      ctx.fillStyle = ctx.createPattern(paperTexture() as CanvasImageSource, "repeat")!;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    });
    // Lyrics are written over the canvas being painted, and give way to the wall at the end.
    const overview = ending ? smooth((t - (frame.range.end - 5)) / 3.4) : 0;
    if (overview < 1) drawLyric(ctx, frame, look, env.text * (1 - overview));
    if (labelled && overview > 0) {
      const bottom = toScreen(0, span.y);
      const left = toScreen(0, 0);
      drawLabel(ctx, frame, look, left.x, bottom.y + 90 * (Math.min(W, H) / 1080), span.x * cam.s * W, overview, total, sections.length);
    }
  }
  if (env.intro < 1) {
    ctx.fillStyle = rgba(look.paper, 1 - env.intro);
    ctx.fillRect(0, 0, W, H);
  }
  // No fade at the end: the video holds on the finished wall.
  ctx.restore();
}

export const portrait: Style = {
  id: "portrait",
  name: "Portrait",
  description: "The song paints itself: each section gets its own canvas, lines following a current the music bends. Between sections the camera steps back to hang each finished canvas, and the video ends on the whole wall with its label. Lyrics are written across as they're sung.",
  usesArt: false,
  params: [
    ...paletteParams(DUSK),
    { key: "paper", label: "Paper", kind: "choice", default: 0, choices: [0, 1], labels: ["Cream", "Black"], swatches: ["#eee7da", "#0b0a10"] },
    { key: "density", label: "Strokes", kind: "range", min: 0.4, max: 2, step: 0.1, default: 1 },
    { key: "length", label: "Stroke length", kind: "range", min: 0.4, max: 1.6, step: 0.1, default: 1 },
    { key: "label", label: "Label under the wall at the end", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    drawPainting(ctx, frame, chosenPalette(frame.params, DUSK));
  },
};
