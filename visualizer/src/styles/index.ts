import type { Style, StyleParams } from "../types";
import { prism } from "./prism";
import { vinyl } from "./vinyl";

export const STYLES: Style[] = [prism, vinyl];

export function getStyle(id: string): Style {
  return STYLES.find((s) => s.id === id) ?? prism;
}

export function defaultParams(style: Style): StyleParams {
  return Object.fromEntries(style.params.map((p) => [p.key, p.default]));
}
