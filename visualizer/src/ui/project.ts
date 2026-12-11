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
