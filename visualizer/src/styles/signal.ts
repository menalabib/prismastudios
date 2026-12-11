import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, TAU, clamp, drawFinish, drive, envelope, isBacking } from "./common";
import { chosenPalette, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

const MONO = `Menlo, Monaco, "Courier New", monospace`;
const PHOSPHOR = 6;

/* ---------- layout ---------- */

interface Layout {
  tunnel: { cx: number; cy: number; R: number };
  scope: Rect;
  trace: Rect;
  readout: { x: number; y: number; width: number };
  header: { y: number };
  scale: number;
}

function layout(frame: Frame): Layout {
  const { width: W, height: H, safeArea: s } = frame;
  if (W > H) {
    const scale = H / 1080;
    const size = Math.round(H * 0.72);
    const scope = { x: Math.round(W * 0.07), y: Math.round((H - size) / 2 + H * 0.03), w: size, h: size };
    const rx = scope.x + size + Math.round(W * 0.05);
    return {
      tunnel: { cx: Math.round(W * 0.3), cy: Math.round(H * 0.52), R: H * 0.29 },
      scope,
      trace: { x: rx, y: Math.round(H * 0.24), w: W - rx - Math.round(W * 0.06), h: Math.round(H * 0.24) },
      readout: { x: rx, y: Math.round(H * 0.64), width: W - rx - Math.round(W * 0.06) },
      header: { y: Math.round(H * 0.09) },
      scale,
    };
  }
  const scale = W / 1080;
  const size = Math.round(W * 0.86);
  const scope = { x: Math.round((W - size) / 2), y: s.y + Math.round(10 * scale), w: size, h: size };
  return {
    tunnel: { cx: W / 2, cy: Math.round(s.y + size * 0.5), R: W * 0.4 },
    scope,
    trace: { x: scope.x, y: scope.y + size + Math.round(36 * scale), w: size, h: Math.round(H * 0.08) },
    readout: { x: scope.x + Math.round(24 * scale), y: scope.y + size + Math.round(H * 0.08 + 190 * scale), width: size - Math.round(48 * scale) },
    header: { y: Math.round(s.y - 40 * scale) },
    scale,
  };
}

/* ---------- the beam ---------- */

function beamStroke(ctx: CanvasRenderingContext2D, beam: RGB, width: number, alpha: number): void {
  // Glow built from wide faint strokes under the bright core: the look of a blur at a fraction of its cost.
  ctx.strokeStyle = rgba(beam, 0.08 * alpha);
  ctx.lineWidth = width * 9;
  ctx.stroke();
  ctx.strokeStyle = rgba(beam, 0.22 * alpha);
  ctx.lineWidth = width * 3.5;
  ctx.stroke();
  ctx.strokeStyle = rgba(mixRGB(beam, [255, 255, 255], 0.35), alpha);
  ctx.lineWidth = width;
  ctx.stroke();
}

/** A two-pole low-pass of the mid signal, so a band of the song can be drawn as a clean line. */
function lowpass(smp: { left: Float32Array; right: Float32Array; sampleRate: number }, cutoff: number): Float32Array {
  const n = smp.left.length;
  const a = 1 - Math.exp((-TAU * cutoff) / smp.sampleRate);
  const out = new Float32Array(n);
  let y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    y1 += a * ((smp.left[i] + smp.right[i]) * 0.5 - y1);
    y2 += a * (y1 - y2);
    out[i] = y2;
  }
  return out;
}

/** The period of the strongest repeating shape in x, in samples, by autocorrelation. */
function period(x: Float32Array, from: number, minLag: number, maxLag: number): number {
  let best = minLag, bestScore = -Infinity;
  const len = Math.min(2048, x.length - from - maxLag);
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let s = 0;
    for (let i = 0; i < len; i += 3) s += x[from + i] * x[from + i + lag];
    if (s > bestScore) { bestScore = s; best = lag; }
  }
  return best;
}

function peakOf(x: Float32Array, from: number, to: number): number {
  let p = 1e-5;
  for (let i = from; i < to; i++) p = Math.max(p, Math.abs(x[i]));
  return p;
}

/** The body of the sound over time, triggered on a rising zero crossing so it holds still like a real scope. */
function drawTrace(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, env: number): void {
  const smp = frame.samples;
  if (!smp) return;
  const r = L.trace;
  const body = lowpass(smp, 900);
  const n = body.length;
  const span = 4096;
  let start = n - span - 2048;
  for (let i = start; i < n - span; i++) if (body[i - 1] < 0 && body[i] >= 0) { start = i; break; }
  const amp = (r.h * 0.42) / peakOf(body, start, start + span) * (0.5 + 0.5 * frame.features.level);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.04);
  ctx.clip();
  ctx.globalCompositeOperation = "lighter";
  ctx.beginPath();
  for (let k = 0; k < span; k += 4) {
    const x = r.x + (k / span) * r.w, y = r.y + r.h / 2 - body[start + k] * amp;
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  beamStroke(ctx, beam, Math.max(1.2, 2 * L.scale), env);
  ctx.restore();
}

/* ---------- the tunnel ---------- */

/**
 * The song's recent past as a tunnel: each ring is one fixed stretch of audio wrapped round a circle,
 * and as time passes it drifts back into depth, so you fly through your own waveform. A neon floor
 * scrolls toward you on the music clock, the camera sways with the song, and the bass draws the
 * figure at the vanishing point.
 */
function drawTunnel(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, L: Layout, beam: RGB, accent: RGB, env: number): void {
  const smp = frame.samples;
  const { width: W, height: H } = frame;
  const d = drive(frame);
  const flow = frame.features.flow;
  // Background: deep space with a glow at the vanishing point.
  ctx.fillStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.6), 1);
  ctx.fillRect(0, 0, W, H);
  const sway = Number(frame.params.motion ?? 0.6);
  const vx = L.tunnel.cx + W * 0.05 * sway * Math.sin(flow * 0.31), vy = L.tunnel.cy + H * 0.03 * sway * Math.sin(flow * 0.23 + 1.3);
  const core = ctx.createRadialGradient(vx, vy, 0, vx, vy, L.tunnel.R * 1.6);
  core.addColorStop(0, rgba(mixRGB(beam, accent, 0.5), (0.18 + 0.2 * frame.features.level) * env));
  core.addColorStop(1, rgba(beam, 0));
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // The floor: lines receding to the vanishing point, and crossbars rushing toward the camera.
  const floorY = vy + L.tunnel.R * 0.95;
  ctx.strokeStyle = rgba(accent, 0.22 * env);
  ctx.lineWidth = Math.max(1, 1.4 * L.scale);
  ctx.beginPath();
  for (let i = -10; i <= 10; i++) {
    ctx.moveTo(vx + i * W * 0.012, floorY);
    ctx.lineTo(vx + i * W * 0.35, H * 1.05);
  }
  ctx.stroke();
  const scroll = (flow * 1.6) % 1;
  for (let i = 0; i < 10; i++) {
    const z = 1 + (i - scroll) * 0.9;
    if (z <= 0.2) continue;
    const y = floorY + (H - floorY) * (1.6 / (z + 0.6)) ** 2 * 0.62;
    if (y > H) continue;
    ctx.globalAlpha = env * clamp(1.2 - z / 9) * (0.5 + 0.5 * d.hit);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (!smp) { ctx.restore(); return; }
  const n = smp.left.length;
  const body = lowpass(smp, 420);
  const bodyPeak = peakOf(body, n - 4096, n);
  const chunk = 2048;
  // Rings are pinned to absolute stretches of the song, so each keeps its shape as it recedes.
  const endAbs = Math.round(frame.t * smp.sampleRate);
  const startAbs = endAbs - n;
  const lw = Math.max(1.2, 2.4 * L.scale);
  const punch = 1 + 0.05 * d.hit;
  for (let c = Math.floor(endAbs / chunk) - 1; c * chunk >= startAbs + 512; c--) {
    const cAbs = c * chunk;
    const depth = (endAbs - (cAbs + chunk)) / chunk; // 0 just finished, growing as it recedes
    if (depth > 14) break;
    const z = 1 + depth * 0.42;
    const R = (L.tunnel.R * punch) / z;
    // Rings swell with the song, but never so far that they run into the words.
    const amp = (R * (0.16 + 0.22 * frame.features.level)) / bodyPeak;
    const cxz = L.tunnel.cx + (vx - L.tunnel.cx) * (1 - 1 / z), cyz = L.tunnel.cy + (vy - L.tunnel.cy) * (1 - 1 / z);
    const off = cAbs - startAbs;
    const turn = c * 0.37 + flow * 0.12;
    ctx.beginPath();
    for (let j = 0; j <= chunk; j += 8) {
      const i = off + (j % chunk);
      const blend = 96;
      let v = body[i];
      if (j > chunk - blend) v = v + (body[off + (j - chunk + blend)] - v) * ((j - (chunk - blend)) / blend);
      const a = turn + (j / chunk) * TAU;
      const rr = R + v * amp;
      const x = cxz + Math.cos(a) * rr, y = cyz + Math.sin(a) * rr;
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    // Near rings in the beam's colour, far ones shifting toward the accent and fading.
    const fade = clamp(1 - depth / 14) ** 1.4;
    const col = mixRGB(beam, accent, clamp(depth / 8));
    beamStroke(ctx, col, lw / Math.sqrt(z), env * fade * (depth < 1 ? 1 : 0.75) * (0.75 + 0.25 * d.hit));
  }
  // The bass at the vanishing point, plotted against itself a quarter period later so it closes.
  const bass = lowpass(smp, 120);
  const from = n - 2048 - 1400;
  const per = period(bass, from, 160, 1300);
  const tau = Math.max(8, Math.round(per / 4));
  const size = (L.tunnel.R * 0.28 * (0.4 + 0.6 * d.bass)) / peakOf(bass, from, n);
  ctx.beginPath();
  for (let i = from; i + tau < n; i += 3) {
    const x = vx + bass[i] * size, y = vy - bass[i + tau] * size;
    if (i === from) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  beamStroke(ctx, accent, lw, env * (0.5 + 0.5 * d.bass));
  // Sparks where the top end flares, riding the nearest ring.
  if (d.highs > 0.08) {
    const near = Math.floor(endAbs / chunk) - 1;
    const off = near * chunk - startAbs;
    const R = L.tunnel.R * punch;
    const amp = (R * (0.16 + 0.22 * frame.features.level)) / bodyPeak;
    ctx.fillStyle = rgba(mixRGB(beam, [255, 255, 255], 0.65), 1);
    for (let j = 0; j < chunk; j += 64) {
      let e = 0;
      for (let i = off + j; i < off + j + 64 && i < n; i++) e = Math.max(e, Math.abs((smp.left[i] + smp.right[i]) * 0.5 - body[i]));
      const sp = clamp(e * 6) ** 2 * d.highs;
      if (sp < 0.12) continue;
      const a = near * 0.37 + flow * 0.12 + (j / chunk) * TAU;
      const rr = R + body[off + j] * amp;
      ctx.globalAlpha = env * sp;
      ctx.beginPath();
      ctx.arc(L.tunnel.cx + Math.cos(a) * rr, L.tunnel.cy + Math.sin(a) * rr, (1.5 + 3 * sp) * L.scale, 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

/* ---------- readouts ---------- */

function timecode(t: number): string {
  const m = Math.floor(t / 60), s = Math.floor(t % 60), cs = Math.floor((t % 1) * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function drawHeader(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, alpha: number, showText: boolean): void {
  const size = Math.round(26 * L.scale);
  ctx.save();
  ctx.globalAlpha = alpha * 0.85;
  ctx.fillStyle = rgba(mixRGB(beam, [255, 255, 255], 0.25), 1);
  ctx.shadowColor = rgba(beam, 0.7);
  ctx.shadowBlur = 10 * L.scale;
  ctx.font = `500 ${size}px ${MONO}`;
  ctx.textBaseline = "alphabetic";
  const left = L.scope.x, right = frame.width > frame.height ? L.trace.x + L.trace.w : L.scope.x + L.scope.w;
  ctx.textAlign = "left";
  const label = showText ? ["CH1", frame.title.toUpperCase(), frame.artist.toUpperCase()].filter(Boolean).join("  ·  ") : "CH1";
  ctx.fillText(label, left, L.header.y);
  ctx.textAlign = "right";
  ctx.fillText(timecode(frame.t), right, L.header.y);
  ctx.restore();
}

function typed(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, text: string, y: number, size: number, progress: number, alpha: number, caret: boolean): number {
  const backing = isBacking(text);
  const rtl = ARABIC.test(text);
  const px = Math.round(size * (backing ? 0.82 : 1));
  ctx.font = rtl ? `600 ${px}px "${ARABIC_FONT}", ${MONO}` : `500 ${px}px ${MONO}`;
  const rows: string[] = [];
  let row = "";
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = row ? `${row} ${w}` : w;
    if (row && ctx.measureText("> " + next).width > L.readout.width) { rows.push(row); row = w; } else row = next;
  }
  if (row) rows.push(row);
  const lineH = px * (rtl ? 1.55 : 1.35);
  const total = rows.reduce((n, r) => n + r.length, 0);
  let budget = Math.floor(progress * total + 1e-6);
  ctx.fillStyle = rgba(mixRGB(beam, [255, 255, 255], 0.3), 1);
  ctx.shadowColor = rgba(beam, 0.85);
  ctx.shadowBlur = 14 * L.scale;
  ctx.textBaseline = "alphabetic";
  rows.forEach((r, i) => {
    const ry = y + i * lineH;
    const prompt = i === 0 ? "> " : "  ";
    ctx.globalAlpha = alpha * (backing ? 0.7 : 1);
    ctx.textAlign = "left";
    ctx.direction = "ltr";
    if (rtl) {
      const share = clamp(budget / r.length);
      budget = Math.max(0, budget - r.length);
      ctx.fillText(prompt, L.readout.x, ry);
      if (share <= 0) return;
      const x0 = L.readout.x + ctx.measureText("> ").width, w = ctx.measureText(r).width;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0 + w * (1 - share) - 2, ry - px * 1.3, w * share + 4, px * 1.9);
      ctx.clip();
      ctx.fillText(r, x0, ry);
      ctx.restore();
      return;
    }
    const shown = Math.min(r.length, budget);
    budget -= shown;
    const line = prompt + r.slice(0, shown);
    ctx.fillText(line, L.readout.x, ry);
    if (caret && budget === 0 && progress < 1 && (shown < r.length || i === rows.length - 1) && Math.floor(frame.t * 2.5) % 2 === 0) {
      const cx = L.readout.x + ctx.measureText(line).width;
      ctx.fillRect(cx + px * 0.05, ry - px * 0.8, px * 0.55, px * 0.95);
    }
  });
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
  return rows.length * lineH;
}

function drawReadout(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, alpha: number): void {
  const lyric: ActiveLyric | null = frame.lyric;
  if (!lyric) return;
  const size = (frame.width > frame.height ? 40 : 44) * L.scale;
  const since = frame.t - lyric.start;
  const typing = Math.max(0.4, Math.min((lyric.end - lyric.start) * 0.8, lyric.text.length * 0.05 + 0.3));
  ctx.save();
  if (lyric.prev) {
    const lift = ease(clamp(since / 0.25));
    ctx.font = `500 ${size}px ${MONO}`;
    typed(ctx, frame, L, beam, lyric.prev, L.readout.y - size * 1.6 * lift, size, 1, alpha * (1 - 0.6 * lift), false);
  }
  typed(ctx, frame, L, beam, lyric.text, L.readout.y, size, clamp(since / typing), alpha, true);
  ctx.restore();
}

export const signal: Style = {
  id: "signal",
  name: "Signal",
  description: "Fly through a tunnel made of the song's own waveform, over a neon floor, with the bass drawn at the vanishing point and the lyrics typed on a glowing readout.",
  usesArt: false,
  params: [
    ...paletteParams(PHOSPHOR),
    { key: "motion", label: "Camera sway", kind: "range", min: 0, max: 1, step: 0.05, default: 0.6 },
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.35 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, PHOSPHOR);
    const beam = mixRGB(pal.accents[0], pal.light, 0.25);
    const accent = mixRGB(pal.accents[2 % pal.accents.length], pal.light, 0.35);
    const env = envelope(frame);
    const L = layout(frame);
    const showText = frame.preset.text && frame.params.showText !== false;
    ctx.save();
    drawTunnel(ctx, frame, pal, L, beam, accent, env.intro);
    drawTrace(ctx, frame, L, beam, env.intro);
    if (frame.preset.text) drawHeader(ctx, frame, L, beam, env.text, showText);
    drawReadout(ctx, frame, L, beam, env.text);
    // Scanlines across the whole tube.
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    for (let y = 0; y < frame.height; y += Math.max(2, Math.round(3 * L.scale))) ctx.fillRect(0, y, frame.width, 1);
    drawFinish(ctx, frame, env.outro);
    ctx.restore();
  },
};
