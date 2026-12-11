import type { PresetId, Range, StyleParams } from "../types";

/** Everything about one song's video except the audio itself. */
export interface Project {
  app: "prisma-visualizer";
  version: 1;
  song: { name: string; duration: number };
  title: string;
  artist: string;
  cover: string | null; // JPEG data URL
  rows: string[];       // pasted lyric rows, gaps included
  times: (number | null)[]; // each row's time, null where it has none
  preset: PresetId;
  youtubeFps: number;
  style: string;
  params: StyleParams;
  ranges: { reels: Range; canvas: Range };
  bpm: number;
  beatsPerBar: number;
  beatOne: number;
}

function key(name: string, duration: number): string {
  return `prisma-viz:${name}:${duration.toFixed(1)}`;
}

/** Saves the project in the browser; false when storage is full or blocked. */
export function autosave(p: Project): boolean {
  try {
    localStorage.setItem(key(p.song.name, p.song.duration), JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}

export function restore(name: string, duration: number): Project | null {
  try {
    const raw = localStorage.getItem(key(name, duration));
    return raw ? parseProject(raw) : null;
  } catch {
    return null;
  }
}

export function parseProject(json: string): Project {
  const p = JSON.parse(json) as Project;
  if (p.app !== "prisma-visualizer" || p.version !== 1) throw new Error("That file isn't a Prisma Visualizer project.");
  return p;
}

/** Downscaled JPEG of an image, to keep project files small. */
export async function coverDataUrl(image: ImageBitmap, max = 800): Promise<string> {
  const scale = Math.min(1, max / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
