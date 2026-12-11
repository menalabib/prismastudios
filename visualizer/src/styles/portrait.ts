import { ease } from "../brand";
import type { FeatureTrack, Frame, Range, Style } from "../types";
import { ARABIC, TAU, clamp, drawScale, envelope, isBacking, prng } from "./common";
import { chosenPalette, makeCanvas, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

// The song paints itself: fine strokes follow an invisible current that the music bends,
// and they stay. By the last frame the canvas is a finished painting of the whole song.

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

/** The song's own current: smooth noise over the canvas, a grid of angles looked up between cells. */
function baseField(aspect: number, seed: number): { gw: number; gh: number; angle: Float32Array } {
  const gw = FIELD, gh = Math.ceil(FIELD / aspect);
  const angle = new Float32Array(gw * gh);
  const ox = seed * 17.3, oy = seed * 9.1;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const u = (x / gw) * 1.3 + ox, v = (y / gw) * 1.3 + oy;
      const n = noise(u, v) * 0.75 + noise(u * 2.3 + 3, v * 2.3) * 0.25;
      angle[y * gw + x] = (n - 0.5) * TAU * 1.1;
    }
  }
  return { gw, gh, angle };
}

function fieldAt(f: { gw: number; gh: number; angle: Float32Array }, x: number, y: number): number {
  const fx = clamp(x * f.gw, 0, f.gw - 1.001), fy = clamp(y * f.gw, 0, f.gh - 1.001);
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const a = f.angle[iy * f.gw + ix], b = f.angle[iy * f.gw + ix + 1];
  const c = f.angle[(iy + 1) * f.gw + ix], d = f.angle[(iy + 1) * f.gw + ix + 1];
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
function plan(track: FeatureTrack, beats: number[], range: Range, aspect: number, density: number, length: number): Painting {
  let byKey = paintings.get(track);
  if (!byKey) { byKey = new Map(); paintings.set(track, byKey); }
  const key = `${range.start}|${range.end}|${aspect.toFixed(3)}|${density}|${length}`;
  const cached = byKey.get(key);
  if (cached) return cached;

  const seed = Math.round(track.duration * 1000) % 997;
  const rand = prng(seed * 31 + 5);
  const field = baseField(aspect, seed);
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
    // As a painter does: broad, widely spaced strokes first, then finer ones into the gaps.
    const share = filled / (cols * rows);
    const gap = share < 0.18 ? 3 : share < 0.4 ? 2 : 1;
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
        colour: chord + (rand() < 0.3 ? 1 : 0),
        tone: level,
      });
    }
  }
  strokes.sort((a, b) => a.birth - b.birth);
  const painting = { strokes, seed };
  byKey.set(key, painting);
  if (byKey.size > 6) byKey.delete(byKey.keys().next().value!);
  return painting;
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
function layerAt(painting: Painting, done: number, w: number, h: number, W: number, look: Look, keep: boolean, key: string): Canvas {
  const id = `${w}x${h}`;
  let layer = layers.get(id);
  if (!layer || layer.key !== key) {
    layer = { canvas: freshLayer(w, h, look), key, painted: 0, saves: [] };
    layers.set(id, layer);
    if (layers.size > 3) layers.delete(layers.keys().next().value!);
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
function drawLabel(ctx: CanvasRenderingContext2D, frame: Frame, look: Look, x: number, y: number, w: number, alpha: number, count: number): void {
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
  const facts = [frame.artist, `${count.toLocaleString("en-US")} strokes`, `${mins}:${String(secs).padStart(2, "0")}`].filter(Boolean).join("  ·  ").toUpperCase();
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
  const painting = plan(frame.track, frame.beats, frame.range, W / H, density, length);
  const strokes = painting.strokes;
  const env = envelope(frame);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (frame.preset.loop) {
    // A loop paints and lets each stroke fade over the loop's length, so it ends as it began.
    ctx.fillStyle = rgba(look.paper, 1);
    ctx.fillRect(0, 0, W, H);
    const L = frame.duration;
    for (const s of strokes) {
      const age = (((frame.local - (s.birth - frame.range.start)) % L) + L) % L;
      drawStroke(ctx, s, W, look, ease(clamp(age / GROW)), (1 - age / L) ** 0.7);
    }
  } else {
    const t = frame.t;
    const done = finishedBy(strokes, t);
    const scale = drawScale(ctx);
    const w = Math.round(W * scale), h = Math.round(H * scale);
    const key = `${frame.range.start}|${frame.range.end}|${density}|${length}|${look.paper.join()}|${look.inks.map((c) => c.join()).join("/")}|${strokes.length}`;
    const layer = layerAt(painting, done, w, h, W, look, scale < 0.75, key);
    // In the last seconds the view pulls back from the finished painting to show it hung, with its label.
    const outro = frame.preset.intro && frame.params.label !== false ? ease(clamp((frame.local - (frame.duration - 4.5)) / 3.5)) : 0;
    const wide = W > H;
    const zoom = 1 - (wide ? 0.32 : 0.2) * outro;
    const px = W / 2 - (W * zoom) / 2, py = (wide ? H * 0.36 : H * 0.44) - H * zoom * (wide ? 0.36 : 0.44);
    if (outro > 0) {
      ctx.fillStyle = rgba(look.dark ? [14, 13, 16] : [226, 221, 212], 1);
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${0.35 * outro})`;
      ctx.shadowBlur = 40 * zoom;
      ctx.shadowOffsetY = 14 * zoom;
      ctx.fillStyle = rgba(look.paper, 1);
      ctx.fillRect(px, py, W * zoom, H * zoom);
      ctx.restore();
    }
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(zoom, zoom);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(layer as CanvasImageSource, 0, 0, W, H);
    // The strokes still being drawn, each a pen moving along its path.
    for (let i = done; i < strokes.length && strokes[i].birth <= t; i++) {
      drawStroke(ctx, strokes[i], W, look, ease(clamp((t - strokes[i].birth) / GROW)));
    }
    ctx.globalCompositeOperation = look.dark ? "screen" : "multiply";
    ctx.globalAlpha = look.dark ? 0.05 : 0.16;
    ctx.fillStyle = ctx.createPattern(paperTexture() as CanvasImageSource, "repeat")!;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    if (outro < 1) drawLyric(ctx, frame, look, env.text * (1 - outro));
    if (outro > 0 && frame.preset.text && frame.params.showText !== false) {
      drawLabel(ctx, frame, look, px, py + H * zoom + (wide ? 80 : 90) * (Math.min(W, H) / 1080), W * zoom, outro, done);
    }
  }
  if (env.intro < 1) {
    ctx.fillStyle = rgba(look.paper, 1 - env.intro);
    ctx.fillRect(0, 0, W, H);
  }
  // No fade at the end: the video holds on the finished painting.
  ctx.restore();
}

export const portrait: Style = {
  id: "portrait",
  name: "Portrait",
  description: "The song paints itself: lines follow a current the music bends, and they stay, so the last frame is a finished painting of your song, hung with its label. Lyrics are written across it as they're sung.",
  usesArt: false,
  params: [
    ...paletteParams(DUSK),
    { key: "paper", label: "Paper", kind: "choice", default: 0, choices: [0, 1], labels: ["Cream", "Black"], swatches: ["#eee7da", "#0b0a10"] },
    { key: "density", label: "Strokes", kind: "range", min: 0.4, max: 2, step: 0.1, default: 1 },
    { key: "length", label: "Stroke length", kind: "range", min: 0.4, max: 1.6, step: 0.1, default: 1 },
    { key: "label", label: "Gallery label at the end", kind: "toggle", default: true },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    drawPainting(ctx, frame, chosenPalette(frame.params, DUSK));
  },
};
