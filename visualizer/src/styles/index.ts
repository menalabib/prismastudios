import type { Style, StyleParams } from "../types";
import { prism } from "./prism";
import { andalus } from "./andalus";
import { aurora } from "./aurora";
import { bloom } from "./bloom";
import { dunes } from "./dunes";
import { inkStyle } from "./ink";
import { pool } from "./pool";
import { portrait } from "./portrait";
import { resonance } from "./resonance";
import { signal } from "./signal";
import { tracks } from "./tracks";
import { verse } from "./verse";
import { vinyl } from "./vinyl";
import { water } from "./water";

export const STYLES: Style[] = [prism, vinyl, pool, dunes, water, bloom, verse, tracks, portrait, resonance, inkStyle, signal, aurora, andalus];

export function getStyle(id: string): Style {
  return STYLES.find((s) => s.id === id) ?? prism;
}

export function defaultParams(style: Style): StyleParams {
  return Object.fromEntries(style.params.map((p) => [p.key, p.default]));
}
