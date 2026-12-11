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

/* ---------- palettes for styles that don't use the art ---------- */

export const PALETTE_NAMES = ["Prisma", "Gold", "Dusk", "Ocean", "Ember", "Mono", "Phosphor", "Custom"] as const;
export const CUSTOM_PALETTE = PALETTE_NAMES.length - 1;

const PRESETS: Palette[] = [
  PRISMA_PALETTE,
  { accents: [[214, 176, 84], [168, 122, 48], [240, 212, 140], [150, 40, 52]], light: [255, 228, 160], deep: [12, 10, 26] },
  { accents: [[255, 122, 89], [194, 64, 143], [91, 63, 191], [242, 178, 99]], light: [255, 200, 154], deep: [16, 8, 26] },
  { accents: [[23, 195, 178], [34, 124, 157], [123, 223, 242], [67, 97, 238]], light: [160, 240, 255], deep: [2, 14, 26] },
  { accents: [[255, 90, 31], [255, 179, 71], [215, 38, 61], [255, 209, 102]], light: [255, 208, 138], deep: [22, 7, 4] },
  { accents: [[255, 255, 255], [184, 184, 184], [138, 138, 138], [230, 230, 230]], light: [255, 255, 255], deep: [8, 8, 10] },
  { accents: [[87, 255, 138], [40, 200, 110], [170, 255, 200], [60, 230, 160]], light: [190, 255, 210], deep: [2, 10, 6] },
];

/** CSS for each palette's swatch dot, in PALETTE_NAMES order. */
export const PALETTE_SWATCHES = [
  ...PRESETS.map((p) => `linear-gradient(135deg, ${p.accents.slice(0, 3).map((c) => rgba(c, 1)).join(", ")})`),
  "conic-gradient(#f66, #fd6, #6f9, #6cf, #c6f, #f66)",
];

function hexRGB(hex: string): RGB {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
}

/** The palette a no-art style's settings choose, including a custom pair. */
export function chosenPalette(params: Record<string, unknown>, fallback = 0): Palette {
  const index = Number(params.palette ?? fallback);
  if (index !== CUSTOM_PALETTE) return PRESETS[index] ?? PRESETS[fallback];
  const a = hexRGB(String(params.colourA ?? "#ff2bd9")), b = hexRGB(String(params.colourB ?? "#0cc3e6"));
  return {
    accents: [a, b, mixRGB(a, b, 0.5), mixRGB(a, [255, 255, 255], 0.35)],
    light: mixRGB(mixRGB(a, b, 0.3), [255, 255, 255], 0.45),
    deep: mixRGB(mixRGB(a, b, 0.5), [0, 0, 0], 0.9),
  };
}

/** The palette, custom colour and grain settings every no-art style offers. */
export function paletteParams(defaultIndex: number): import("../types").ParamSpec[] {
  return [
    {
      key: "palette", label: "Palette", kind: "choice", default: defaultIndex,
      choices: PALETTE_NAMES.map((_, i) => i), labels: [...PALETTE_NAMES], swatches: PALETTE_SWATCHES,
    },
    { key: "colourA", label: "Colour 1", kind: "colour", default: "#ff2bd9", showIf: { key: "palette", equals: CUSTOM_PALETTE } },
    { key: "colourB", label: "Colour 2", kind: "colour", default: "#0cc3e6", showIf: { key: "palette", equals: CUSTOM_PALETTE } },
  ];
}

const sized = new WeakMap<object, Map<number, AnyCanvas>>();

/**
 * The image at about the size it will be drawn (rounded up to 128 px steps), cached per image:
 * drawing a 2400 px cover into a 600 px card every frame is wasted work.
 */
export function sizedOf(img: CanvasImageSource, px: number): CanvasImageSource {
  const step = Math.max(128, Math.ceil(px / 128) * 128);
  const { width: w, height: h } = img as { width: number; height: number };
  if (step >= Math.max(w, h)) return img;
  let byImage = sized.get(img as object);
  if (!byImage) { byImage = new Map(); sized.set(img as object, byImage); }
  let c = byImage.get(step);
  if (!c) {
    const k = step / Math.max(w, h);
    c = makeCanvas(Math.round(w * k), Math.round(h * k));
    const g = c.getContext("2d") as CanvasRenderingContext2D;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    byImage.set(step, c);
  }
  return c as CanvasImageSource;
}
