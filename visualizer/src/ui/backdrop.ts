import { SPECTRUM } from "../brand";
import { blurredOf, paletteOf, rgba, type Palette } from "../styles/palette";

/** What the backdrop listens to while the song plays: 0..1 spectrum values, low to high. */
export type Listen = () => Float32Array | null;

const TAU = Math.PI * 2;
const FADE_SECONDS = 1.8;

/**
 * The page's moving background. Before there is album art it is the site's Prisma look:
 * black, soft spectrum glows and an equalizer along the bottom that follows the song
 * while it plays. With art, it crossfades into the art's own slowly turning colour field.
 */
export class Backdrop {
  private ctx: CanvasRenderingContext2D;
  private cover: CanvasImageSource | null = null;
  private previous: CanvasImageSource | null = null;
  private fadeStart = -Infinity;
  private bars = new Float32Array(0);
  private pointer: { x: number; y: number } | null = null;
  private glow = { x: 0.5, y: 0.5 };
  private started = performance.now();
  private reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private last = 0;
  /** Set while exporting, so the page leaves the machine to the encoder. */
  paused = false;

  constructor(private canvas: HTMLCanvasElement, private listen: Listen) {
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    addEventListener("resize", () => this.resize());
    addEventListener("pointermove", (e) => { this.pointer = { x: e.clientX / innerWidth, y: e.clientY / innerHeight }; });
    document.addEventListener("pointerleave", () => { this.pointer = null; });
    this.resize();
    requestAnimationFrame((t) => this.frame(t));
  }

  /** Crossfades to the art's field, or back to the Prisma look with null. */
  setCover(cover: CanvasImageSource | null): void {
    if (cover === this.cover) return;
    this.previous = this.cover;
    this.cover = cover;
    this.fadeStart = performance.now();
  }

  private resize(): void {
    // Half the page's CSS resolution: everything here is soft light, and it's a large surface to fill.
    this.canvas.width = Math.round(innerWidth * 0.5);
    this.canvas.height = Math.round(innerHeight * 0.5);
    this.bars = new Float32Array(Math.ceil(innerWidth / 14));
  }

  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    // Thirty updates a second are plenty for a background.
    if (document.hidden || this.paused || now - this.last < 32) return;
    this.last = now;
    const t = (now - this.started) / 1000;
    const { width: W, height: H } = this.canvas;
    const ctx = this.ctx;
    const fade = Math.min(1, (now - this.fadeStart) / (FADE_SECONDS * 1000));
    const k = fade * fade * (3 - 2 * fade);
    const spectrum = this.listen();
    // The layer going out is drawn first, the incoming one over it at rising opacity.
    this.drawLayer(this.previous, t, 1, spectrum);
    if (k < 1 || this.previous !== this.cover) this.drawLayer(this.cover, t, k, spectrum);
    if (k >= 1) this.previous = this.cover;
    // The cursor carries a soft light, as on the site.
    const target = this.pointer ?? { x: 0.5, y: 0.35 };
    this.glow.x += (target.x - this.glow.x) * 0.08;
    this.glow.y += (target.y - this.glow.y) * 0.08;
    const gx = this.glow.x * W, gy = this.glow.y * H, r = Math.max(W, H) * 0.28;
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
    g.addColorStop(0, `rgba(255,255,255,${this.pointer ? 0.06 : 0.025})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.globalCompositeOperation = "screen";
    ctx.fillStyle = g;
    ctx.fillRect(gx - r, gy - r, r * 2, r * 2);
    ctx.globalCompositeOperation = "source-over";
  }

  private drawLayer(cover: CanvasImageSource | null, t: number, alpha: number, spectrum: Float32Array | null): void {
    if (alpha <= 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    if (cover) this.drawField(cover, t);
    else this.drawPrisma(t, spectrum);
    ctx.restore();
  }

  private drawPrisma(t: number, spectrum: Float32Array | null): void {
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    const s = this.reduce ? 0 : t;
    // Two slow spectrum glows.
    const glows: [number, number, string][] = [
      [0.22 + 0.06 * Math.sin(s * 0.11), 0.28 + 0.05 * Math.cos(s * 0.09), SPECTRUM[2]],
      [0.8 + 0.05 * Math.cos(s * 0.08), 0.62 + 0.06 * Math.sin(s * 0.1), SPECTRUM[1]],
    ];
    for (const [x, y, c] of glows) {
      const r = Math.max(W, H) * 0.55;
      const g = ctx.createRadialGradient(x * W, y * H, 0, x * W, y * H, r);
      g.addColorStop(0, hexA(c, 0.16));
      g.addColorStop(1, hexA(c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    // The site's equalizer: thin spectrum bars rising from the bottom, following the song when it plays.
    const n = this.bars.length;
    const step = W / n;
    const height = H * 0.3;
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    SPECTRUM.forEach((c, i) => grad.addColorStop(i / (SPECTRUM.length - 1), c));
    ctx.fillStyle = grad;
    const intro = this.reduce ? 1 : 1 - Math.pow(1 - Math.min(1, t / 1.8), 3);
    for (let i = 0; i < n; i++) {
      const x = i / n;
      let target = (0.5 + 0.5 * Math.sin(s * 1.4 + i * 0.23)) * (0.5 + 0.5 * Math.sin(s * 0.7 + i * 0.09 + 1.7));
      target = 0.06 + target * (0.3 + 0.35 * Math.sin(Math.PI * x));
      if (spectrum) {
        // Left to right is low to high, as on the site.
        const v = spectrum[Math.min(spectrum.length - 1, Math.floor(x * spectrum.length))];
        target = 0.04 + 0.85 * v ** 1.4;
      }
      this.bars[i] += (Math.min(target, 1) * intro - this.bars[i]) * 0.18;
      const h = Math.max(2, this.bars[i] * height);
      ctx.globalAlpha = 0.85;
      ctx.fillRect(i * step, H - h, step * 0.5, h);
    }
    ctx.globalAlpha = 1;
    const fadeTop = ctx.createLinearGradient(0, H - height, 0, H);
    fadeTop.addColorStop(0, "rgba(0,0,0,0.6)");
    fadeTop.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = fadeTop;
    ctx.fillRect(0, H - height, W, height);
  }

  private drawField(cover: CanvasImageSource, t: number): void {
    const ctx = this.ctx;
    const { width: W, height: H } = this.canvas;
    const pal: Palette = paletteOf(cover);
    const art = blurredOf(cover) as CanvasImageSource;
    const s = this.reduce ? 0 : t;
    ctx.fillStyle = rgba(pal.deep, 1);
    ctx.fillRect(0, 0, W, H);
    const big = Math.max(W, H) * 1.6;
    const layers: [number, number, number, number][] = [
      [1, 90, 0, 1],
      [1.35, -120, 2.1, 0.35],
    ];
    layers.forEach(([k, period, phase, alpha], i) => {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.translate(W / 2 + W * 0.05 * Math.sin(s * 0.05 + phase), H / 2 + H * 0.04 * Math.cos(s * 0.04 + phase));
      ctx.rotate((s * TAU) / period);
      if (i > 0) ctx.scale(-1, 1);
      const size = big * k;
      ctx.drawImage(art, -size / 2, -size / 2, size, size);
      ctx.restore();
    });
    // Keep the page legible: dim the field and darken the edges.
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.fillRect(0, 0, W, H);
    const v = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) * 0.6);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,0.6)");
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);
  }
}

function hexA(hex: string, a: number): string {
  return rgba([parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)], a);
}

/** Sets the page's accent colours from the art (or back to Prisma's), for CSS to fade between. */
export function applyAccents(cover: CanvasImageSource | null): void {
  const root = document.documentElement.style;
  if (!cover) {
    root.setProperty("--a1", SPECTRUM[1]);
    root.setProperty("--a2", SPECTRUM[2]);
    root.setProperty("--a3", SPECTRUM[4]);
    return;
  }
  const pal = paletteOf(cover);
  const c = (i: number) => rgba(pal.accents[i % pal.accents.length], 1);
  root.setProperty("--a1", c(0));
  root.setProperty("--a2", rgba(pal.light, 1));
  root.setProperty("--a3", c(1));
}
