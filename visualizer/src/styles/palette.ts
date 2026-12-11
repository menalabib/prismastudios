import { SPECTRUM } from "../brand";

export type RGB = [number, number, number];

/** Colours a style draws with: accents for light and glow, plus a deep tone for shadows. */
export interface Palette {
  accents: RGB[]; // vivid colours, most prominent first
  light: RGB;     // the brightest accent, lifted, for glows and highlights
  deep: RGB;      // a dark tone of the image, for shadows and the base
}

const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export const PRISMA_PALETTE: Palette = {
  accents: SPECTRUM.map(hex),
  light: [255, 140, 235],
  deep: [8, 4, 20],
};

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

export function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function size(img: CanvasImageSource): [number, number] {
  const i = img as { width: number; height: number };
  return [i.width, i.height];
}

function hsv([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r / 255) h = ((g - b) / 255 / d) % 6;
    else if (max === g / 255) h = (b - r) / 255 / d + 2;
    else h = (r - g) / 255 / d + 4;
  }
  return [((h * 60) + 360) % 360, max === 0 ? 0 : d / max, max];
}

/** Raises saturation and brightness toward vivid, keeping the hue. */
function vivid(c: RGB, sat = 1.25, lift = 1.15): RGB {
  const mean = (c[0] + c[1] + c[2]) / 3;
  return c.map((v) => Math.min(255, Math.max(0, (mean + (v - mean) * sat) * lift))) as RGB;
}

const palettes = new WeakMap<object, Palette>();

/** The image's palette: its most prominent vivid hues and a deep tone. Cached per image. */
export function paletteOf(img: CanvasImageSource): Palette {
  const cached = palettes.get(img as object);
  if (cached) return cached;
  const n = 48;
  const c = makeCanvas(n, n);
  const g = c.getContext("2d") as CanvasRenderingContext2D;
  g.drawImage(img, 0, 0, n, n);
  const data = g.getImageData(0, 0, n, n).data;
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  let dr = 0, dg = 0, db = 0, dw = 0;
  for (let i = 0; i < data.length; i += 4) {
    const px: RGB = [data[i], data[i + 1], data[i + 2]];
    const [h, s, v] = hsv(px);
    const w = s * s * v * v;
    const bin = bins[Math.floor(h / 30) % 12];
    bin.w += w; bin.r += px[0] * w; bin.g += px[1] * w; bin.b += px[2] * w;
    const dark = (1 - v) ** 2 + 0.05;
    dr += px[0] * dark; dg += px[1] * dark; db += px[2] * dark; dw += dark;
  }
  const ranked = bins.filter((b) => b.w > 0).sort((a, b) => b.w - a.w);
  const total = ranked.reduce((sum, b) => sum + b.w, 0);
  // Hues that barely appear would read as noise; keep those with a real share.
  const accents = ranked.filter((b, i) => i === 0 || b.w > total * 0.06).slice(0, 4)
    .map((b) => vivid([b.r / b.w, b.g / b.w, b.b / b.w]));
  const palette: Palette = accents.length
    ? {
      accents,
      light: vivid(accents.reduce((best, a) => (hsv(a)[2] > hsv(best)[2] ? a : best), accents[0]), 1.1, 1.35),
      deep: [dr / dw * 0.35, dg / dw * 0.35, db / dw * 0.35],
    }
    : { accents: [[200, 200, 200]], light: [255, 255, 255], deep: [10, 10, 12] };
  palettes.set(img as object, palette);
  return palette;
}

const blurred = new WeakMap<object, AnyCanvas>();

/**
 * A heavily blurred copy of the image: shrunk to a few dozen pixels and grown back
 * smoothly, so drawing it large costs no more than one image draw. Cached per image.
 */
export function blurredOf(img: CanvasImageSource): AnyCanvas {
  const cached = blurred.get(img as object);
  if (cached) return cached;
  const [w, h] = size(img);
  const tiny = 56, big = 360;
  const ratio = h / w;
  const a = makeCanvas(tiny, Math.max(1, Math.round(tiny * ratio)));
  const ag = a.getContext("2d") as CanvasRenderingContext2D;
  ag.imageSmoothingQuality = "high";
  ag.drawImage(img, 0, 0, a.width, a.height);
  const mid = makeCanvas(150, Math.max(1, Math.round(150 * ratio)));
  const mg = mid.getContext("2d") as CanvasRenderingContext2D;
  mg.imageSmoothingQuality = "high";
  mg.drawImage(a as CanvasImageSource, 0, 0, mid.width, mid.height);
  const b = makeCanvas(big, Math.max(1, Math.round(big * ratio)));
  const bg = b.getContext("2d") as CanvasRenderingContext2D;
  bg.imageSmoothingQuality = "high";
  bg.drawImage(mid as CanvasImageSource, 0, 0, b.width, b.height);
  blurred.set(img as object, b);
  return b;
}

export function rgba(c: RGB, a: number): string {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a < 0 ? 0 : a > 1 ? 1 : a})`;
}

export function mixRGB(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
