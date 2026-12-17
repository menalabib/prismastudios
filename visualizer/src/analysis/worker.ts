// Runs analysis off the page's thread, so animations keep moving while a song is read.
import { analyze } from "./analyze";
import type { FeatureTrack } from "../types";

self.onmessage = (e: MessageEvent<{ samples: Float32Array; sampleRate: number; fps: number }>) => {
  const { samples, sampleRate, fps } = e.data;
  const track: FeatureTrack = analyze(samples, sampleRate, { fps });
  const buffers = new Set<ArrayBufferLike>([
    track.rms.buffer, track.level.buffer, track.flow.buffer, track.spectrum.buffer, track.peaks.buffer, track.chroma.buffer, track.stems.voice.buffer, track.stems.music.buffer, track.stems.drums.buffer,
    ...track.bandEnergy.map((a) => a.buffer), ...track.bands.map((a) => a.buffer),
  ]);
  (self as unknown as Worker).postMessage(track, [...buffers] as Transferable[]);
};
