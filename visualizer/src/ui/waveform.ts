import { SPECTRUM } from "../brand";
import type { Range } from "../types";

export interface WaveLine {
  row: number;  // the lyric row this block times
  time: number;
  end: number;
  text: string;
}

export interface WaveModel {
  duration: number;
  peaks: Float32Array;
  playhead: number;
  range: Range | null;   // the exported section, shaded outside; null for the full song
  bars: number[];        // bar lines to draw (Canvas loop), seconds
  lines: WaveLine[];     // lyric blocks
  selected: number;      // selected lyric line, -1 for none
}

export interface WaveHandlers {
  seek(t: number): void;
  range(r: Range, done: boolean, edge: "start" | "end" | "move"): void;
  moveLine(index: number, t: number, done: boolean): void;
  pickLine(index: number): void;
}

const LYRIC_STRIP = 18;
const HANDLE = 8;

type Drag =
  | { kind: "seek" }
  | { kind: "start" | "end"; last?: Range }
  | { kind: "move"; from: number; range: Range; moved: boolean; last?: Range }
  | { kind: "line"; index: number; from: number; time: number; moved: boolean };

/** Song overview: waveform, playhead, section handles and draggable lyric blocks. */
export class Waveform {
  private model: WaveModel | null = null;
  private drag: Drag | null = null;
  private ctx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement, private on: WaveHandlers) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.draw()).observe(canvas);
    canvas.addEventListener("pointerdown", (e) => this.down(e));
    canvas.addEventListener("pointermove", (e) => this.move(e));
    canvas.addEventListener("pointerup", (e) => this.up(e));
    canvas.addEventListener("pointercancel", () => { this.drag = null; });
  }

  private drawn = "";

  /** Redraws only when something visible changed: the playhead by a pixel, the section, bars or lyric blocks. */
  update(model: WaveModel): void {
    this.model = model;
    const px = Math.round((model.playhead / (model.duration || 1)) * this.width);
    const key = [
      px, this.width, this.canvas.clientHeight, model.peaks.length, model.duration,
      model.range ? `${model.range.start.toFixed(3)}-${model.range.end.toFixed(3)}` : "-",
      model.bars.length, model.selected, model.lines.map((l) => l.time.toFixed(2)).join(","),
    ].join("|");
    if (key === this.drawn) return;
    this.drawn = key;
    this.draw();
  }

  private get width(): number { return this.canvas.clientWidth; }
  private get strip(): number { return this.model?.lines.length ? LYRIC_STRIP : 0; }
  private get waveHeight(): number { return this.canvas.clientHeight - this.strip; }
  private x(t: number): number { return (t / (this.model?.duration || 1)) * this.width; }
  private t(x: number): number { return Math.max(0, Math.min(this.model?.duration ?? 0, (x / this.width) * (this.model?.duration ?? 0))); }

  private hit(e: PointerEvent): Drag {
    const m = this.model!;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (y > this.waveHeight) {
      for (let i = m.lines.length - 1; i >= 0; i--) {
        const l = m.lines[i];
        if (x >= this.x(l.time) - 2 && x <= Math.max(this.x(l.end), this.x(l.time) + 6)) {
          return { kind: "line", index: i, from: x, time: l.time, moved: false };
        }
      }
      return { kind: "seek" };
    }
    if (m.range) {
      if (Math.abs(x - this.x(m.range.start)) <= HANDLE) return { kind: "start" };
      if (Math.abs(x - this.x(m.range.end)) <= HANDLE) return { kind: "end" };
      if (x > this.x(m.range.start) && x < this.x(m.range.end)) return { kind: "move", from: x, range: { ...m.range }, moved: false };
    }
    return { kind: "seek" };
  }

  private down(e: PointerEvent): void {
    if (!this.model) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = this.hit(e);
    if (this.drag.kind === "seek") this.on.seek(this.t(this.localX(e)));
    if (this.drag.kind === "line") this.on.pickLine(this.drag.index);
  }

  private localX(e: PointerEvent): number {
    return e.clientX - this.canvas.getBoundingClientRect().left;
  }

  private move(e: PointerEvent): void {
    const m = this.model;
    if (!m) return;
    if (!this.drag) {
      const d = this.hit(e);
      this.canvas.style.cursor = d.kind === "start" || d.kind === "end" ? "ew-resize" : d.kind === "move" || d.kind === "line" ? "grab" : "pointer";
      return;
    }
    const x = this.localX(e);
    const d = this.drag;
    if (d.kind === "seek") this.on.seek(this.t(x));
    else if (d.kind === "start" && m.range) this.on.range((d.last = { start: Math.min(this.t(x), m.range.end - 0.5), end: m.range.end }), false, "start");
    else if (d.kind === "end" && m.range) this.on.range((d.last = { start: m.range.start, end: Math.max(this.t(x), m.range.start + 0.5) }), false, "end");
    else if (d.kind === "move") {
      if (Math.abs(x - d.from) > 3) d.moved = true;
      if (!d.moved) return;
      const len = d.range.end - d.range.start;
      const start = Math.max(0, Math.min(m.duration - len, d.range.start + this.t(x) - this.t(d.from)));
      this.on.range((d.last = { start, end: start + len }), false, "move");
    } else if (d.kind === "line") {
      if (Math.abs(x - d.from) > 3) d.moved = true;
      if (d.moved) this.on.moveLine(d.index, Math.max(0, d.time + this.t(x) - this.t(d.from)), false);
    }
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    const m = this.model;
    if (!d || !m) return;
    const x = this.localX(e);
    if ((d.kind === "start" || d.kind === "end") && (d.last ?? m.range)) this.on.range(d.last ?? m.range!, true, d.kind);
    if (d.kind === "move") {
      if (d.moved && (d.last ?? m.range)) this.on.range(d.last ?? m.range!, true, "move");
      else this.on.seek(this.t(x));
    }
    if (d.kind === "line" && d.moved) this.on.moveLine(d.index, Math.max(0, d.time + this.t(x) - this.t(d.from)), true);
  }

  draw(): void {
    const dpr = devicePixelRatio || 1;
    const w = this.width, h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const m = this.model;
    if (!m) return;
    const wh = this.waveHeight, mid = wh / 2;

    const gradient = ctx.createLinearGradient(0, 0, w, 0);
    SPECTRUM.forEach((c, i) => gradient.addColorStop(i / (SPECTRUM.length - 1), c));
    const step = 2;
    for (let x = 0; x < w; x += step) {
      const a = Math.floor((x / w) * m.peaks.length), b = Math.max(a + 1, Math.floor(((x + step) / w) * m.peaks.length));
      let p = 0;
      for (let i = a; i < b && i < m.peaks.length; i++) p = Math.max(p, m.peaks[i]);
      const amp = Math.max(1, p * (mid - 6));
      ctx.fillStyle = gradient;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x, mid - amp, step - 0.6, amp * 2);
    }
    ctx.globalAlpha = 1;

    if (m.range) {
      const x0 = this.x(m.range.start), x1 = this.x(m.range.end);
      ctx.fillStyle = "rgba(0,0,0,0.68)";
      ctx.fillRect(0, 0, x0, wh);
      ctx.fillRect(x1, 0, w - x1, wh);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, 0.5, x1 - x0 - 1, wh - 1);
      ctx.fillStyle = "#fff";
      for (const x of [x0, x1]) {
        ctx.beginPath();
        ctx.roundRect(x - 3, mid - 14, 6, 28, 3);
        ctx.fill();
      }
    }
    if (m.bars.length) {
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.beginPath();
      for (const b of m.bars) {
        const x = Math.round(this.x(b)) + 0.5;
        ctx.moveTo(x, wh - 10);
        ctx.lineTo(x, wh);
      }
      ctx.stroke();
    }

    // Lyric blocks.
    ctx.fillStyle = "rgba(255,255,255,0.03)";
    ctx.fillRect(0, wh, w, this.strip);
    ctx.font = "10px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    m.lines.forEach((l, i) => {
      if (!l.text) return;
      const x0 = this.x(l.time), x1 = Math.max(x0 + 4, this.x(l.end) - 1);
      ctx.fillStyle = i === m.selected ? "#fff" : "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.roundRect(x0, wh + 3, x1 - x0, LYRIC_STRIP - 6, 3);
      ctx.fill();
      if (x1 - x0 > 24) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 4, wh, x1 - x0 - 8, LYRIC_STRIP);
        ctx.clip();
        ctx.fillStyle = i === m.selected ? "#000" : "rgba(255,255,255,0.8)";
        ctx.fillText(l.text, x0 + 5, wh + LYRIC_STRIP / 2);
        ctx.restore();
      }
    });

    const px = Math.round(this.x(m.playhead)) + 0.5;
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
  }
}
