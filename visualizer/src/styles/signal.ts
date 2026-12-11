import { ARABIC_FONT, ease } from "../brand";
import type { ActiveLyric, Frame, Rect, Style } from "../types";
import { ARABIC, TAU, clamp, drawFinish, envelope, isBacking } from "./common";
import { chosenPalette, mixRGB, paletteParams, rgba, type Palette, type RGB } from "./palette";

const MONO = `Menlo, Monaco, "Courier New", monospace`;
const PHOSPHOR = 6;

/* ---------- layout ---------- */

interface Layout {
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
    scope,
    trace: { x: scope.x, y: scope.y + size + Math.round(36 * scale), w: size, h: Math.round(H * 0.08) },
    readout: { x: scope.x + Math.round(24 * scale), y: scope.y + size + Math.round(H * 0.08 + 190 * scale), width: size - Math.round(48 * scale) },
    header: { y: Math.round(s.y - 40 * scale) },
    scale,
  };
}

/* ---------- screen ---------- */

function drawScreen(ctx: CanvasRenderingContext2D, frame: Frame, pal: Palette, L: Layout, beam: RGB, env: number): void {
  const { width: W, height: H, features: f } = frame;
  ctx.fillStyle = rgba(mixRGB(pal.deep, [0, 0, 0], 0.55), 1);
  ctx.fillRect(0, 0, W, H);
  const flare = Number.isFinite(f.sinceBeat) ? Math.exp(-f.sinceBeat / 0.4) : 0;
  for (const r of [L.scope, L.trace]) {
    // The tube face: dark glass with a faint glow of the phosphor.
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.04);
    const g = ctx.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.7);
    g.addColorStop(0, rgba(mixRGB(beam, [0, 0, 0], 0.82), (0.9 + 0.1 * flare) * env));
    g.addColorStop(1, rgba(mixRGB(beam, [0, 0, 0], 0.95), env));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.clip();
    // Graticule: ten by eight divisions, with fine ticks on the centre lines.
    ctx.strokeStyle = rgba(beam, (0.12 + 0.05 * flare) * env);
    ctx.lineWidth = Math.max(1, L.scale);
    const cols = 10, rows = r === L.scope ? 10 : 4;
    ctx.beginPath();
    for (let i = 1; i < cols; i++) { const x = r.x + (r.w * i) / cols; ctx.moveTo(x, r.y); ctx.lineTo(x, r.y + r.h); }
    for (let j = 1; j < rows; j++) { const y = r.y + (r.h * j) / rows; ctx.moveTo(r.x, y); ctx.lineTo(r.x + r.w, y); }
    ctx.stroke();
    ctx.strokeStyle = rgba(beam, 0.22 * env);
    ctx.beginPath();
    for (let i = 0; i < cols * 5; i++) {
      const x = r.x + (r.w * i) / (cols * 5), y = r.y + r.h / 2;
      ctx.moveTo(x, y - 4 * L.scale); ctx.lineTo(x, y + 4 * L.scale);
    }
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = rgba(mixRGB(beam, [255, 255, 255], 0.3), 0.18 * env);
    ctx.lineWidth = Math.max(1.5, 2 * L.scale);
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.04);
    ctx.stroke();
  }
}

/* ---------- the beam ---------- */

function beamStroke(ctx: CanvasRenderingContext2D, beam: RGB, width: number, alpha: number): void {
  ctx.strokeStyle = rgba(beam, 0.25 * alpha);
  ctx.lineWidth = width * 4;
  ctx.stroke();
  ctx.strokeStyle = rgba(mixRGB(beam, [255, 255, 255], 0.35), alpha);
  ctx.lineWidth = width;
  ctx.shadowColor = rgba(beam, 0.9 * alpha);
  ctx.shadowBlur = width * 6;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

/** The figure: the sound plotted against itself a moment later, turned 45°. Older points fade, like phosphor. */
function drawFigure(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, env: number): void {
  const smp = frame.samples;
  if (!smp) return;
  const r = L.scope;
  const n = smp.left.length;
  const tau = Math.max(4, Math.round(smp.sampleRate / (TAU * 240)));
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  // Smoothed a little, so the beam draws flowing loops rather than every bit of hiss.
  const k = 10;
  const midS = new Float32Array(n), sideS = new Float32Array(n);
  let accM = 0, accS = 0;
  for (let i = 0; i < n; i++) {
    accM += (smp.left[i] + smp.right[i]) * 0.5;
    accS += (smp.left[i] - smp.right[i]) * 0.5;
    if (i >= k) { accM -= (smp.left[i - k] + smp.right[i - k]) * 0.5; accS -= (smp.left[i - k] - smp.right[i - k]) * 0.5; }
    midS[i] = accM / Math.min(k, i + 1);
    sideS[i] = accS / Math.min(k, i + 1);
  }
  const mid = (i: number) => midS[i];
  const side = (i: number) => sideS[i];
  const segments = 8;
  const per = Math.floor((n - tau) / segments);
  let peak = 1e-4;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(midS[i]) + Math.abs(sideS[i]) * 0.6);
  const size = (r.w * 0.34) * (0.45 + 0.55 * frame.features.level) / peak;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, r.w * 0.04);
  ctx.clip();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineJoin = "round";
  for (let sgm = 0; sgm < segments; sgm++) {
    ctx.beginPath();
    for (let i = sgm * per; i <= (sgm + 1) * per && i + tau < n; i += 2) {
      const a = mid(i) + side(i) * 0.6, b = mid(i + tau) - side(i) * 0.6;
      const x = cx + ((a - b) / Math.SQRT2) * size;
      const y = cy - ((a + b) / Math.SQRT2) * size;
      if (i === sgm * per) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    beamStroke(ctx, beam, Math.max(1.2, 2.2 * L.scale), env * (0.18 + 0.82 * ((sgm + 1) / segments) ** 2));
  }
  ctx.restore();
}

/** The waveform, triggered on a rising zero crossing so it holds still like a real scope. */
function drawTrace(ctx: CanvasRenderingContext2D, frame: Frame, L: Layout, beam: RGB, env: number): void {
  const smp = frame.samples;
  if (!smp) return;
  const r = L.trace;
  const n = smp.left.length;
  const mid = (i: number) => (smp.left[i] + smp.right[i]) * 0.5;
  const span = Math.floor(n * 0.55);
  let start = 0;
  for (let i = 1; i < n - span; i++) if (mid(i - 1) < 0 && mid(i) >= 0) { start = i; break; }
  let peak = 1e-4;
  for (let i = start; i < start + span; i++) peak = Math.max(peak, Math.abs(mid(i)));
  const amp = (r.h * 0.42) / peak * (0.5 + 0.5 * frame.features.level);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(r.w, r.h) * 0.04);
  ctx.clip();
  ctx.globalCompositeOperation = "lighter";
  ctx.beginPath();
  for (let k = 0; k < span; k += 2) {
    const x = r.x + (k / span) * r.w, y = r.y + r.h / 2 - mid(start + k) * amp;
    if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  beamStroke(ctx, beam, Math.max(1.2, 2 * L.scale), env);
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
  description: "A phosphor oscilloscope drawing the song's actual waveform as moving figures, with the lyrics typed on a glowing readout.",
  usesArt: false,
  params: [
    ...paletteParams(PHOSPHOR),
    { key: "grain", label: "Grain", kind: "range", min: 0, max: 1, step: 0.05, default: 0.35 },
    { key: "showText", label: "Show title", kind: "toggle", default: true },
    { key: "showLyrics", label: "Show lyrics", kind: "toggle", default: true },
  ],
  draw(ctx, frame) {
    const pal = chosenPalette(frame.params, PHOSPHOR);
    const beam = mixRGB(pal.accents[0], pal.light, 0.25);
    const env = envelope(frame);
    const L = layout(frame);
    const showText = frame.preset.text && frame.params.showText !== false;
    ctx.save();
    drawScreen(ctx, frame, pal, L, beam, env.intro);
    drawFigure(ctx, frame, L, beam, env.intro);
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
