export const SPECTRUM = ["#ff0a1e", "#ff2bd9", "#6a2cf0", "#0a63f0", "#0cc3e6", "#00e45a"] as const;

export const DISPLAY_FONT = "Lemon Milk";
export const ARABIC_FONT = "Noto Kufi Arabic";

/** The site's cubic-bezier(0.2, 0.7, 0.2, 1), evaluated for x in 0..1. */
export function ease(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const p1x = 0.2, p1y = 0.7, p2x = 0.2, p2y = 1;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const bx = 3 * (1 - t) * (1 - t) * t * p1x + 3 * (1 - t) * t * t * p2x + t * t * t - x;
    const dx = 3 * (1 - t) * (1 - t) * p1x + 6 * (1 - t) * t * (p2x - p1x) + 3 * t * t * (1 - p2x);
    if (Math.abs(bx) < 1e-6 || dx === 0) break;
    t = Math.min(1, Math.max(0, t - bx / dx));
  }
  return 3 * (1 - t) * (1 - t) * t * p1y + 3 * (1 - t) * t * t * p2y + t * t * t;
}
