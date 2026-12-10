import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output } from "mediabunny";
import { sliceAudio } from "../audio";
import { frameCountFor } from "../presets";
import { buildFrame, type Scene } from "../render/frame";
import type { Preset, Style } from "../types";

const AUDIO_CODEC = "mp4a.40.2";
const AUDIO_BITRATE = 192_000;
const KEYFRAME_SECONDS = 2;

export function videoCodec(preset: Preset): string {
  // High profile; level 4.0 covers 1080p30, 4.2 is needed for 1080p60.
  return preset.fps > 30 ? "avc1.64002A" : "avc1.640028";
}

export function videoBitrate(preset: Preset): number {
  return preset.fps > 30 ? 16_000_000 : 10_000_000;
}

/** Why this browser can't export the preset, or null when it can. */
export async function exportSupport(preset: Preset): Promise<string | null> {
  if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") {
    return "This browser has no WebCodecs encoder. Export in Chrome on macOS.";
  }
  const video = await VideoEncoder.isConfigSupported({
    codec: videoCodec(preset), width: preset.width, height: preset.height,
    bitrate: videoBitrate(preset), framerate: preset.fps, avc: { format: "avc" },
  });
  if (!video.supported) return "This browser can't encode H.264 at this size. Export in Chrome on macOS.";
  if (preset.audio) {
    const audio = await AudioEncoder.isConfigSupported({
      codec: AUDIO_CODEC, sampleRate: 48000, numberOfChannels: 2, bitrate: AUDIO_BITRATE,
    });
    if (!audio.supported) return "This browser can't encode AAC audio. Export in Chrome on macOS.";
  }
  return null;
}

export interface ExportOptions {
  scene: Scene;
  style: Style;
  audio: AudioBuffer | null;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** Renders every frame of the scene's range and returns the MP4. */
export async function exportVideo({ scene, style, audio, onProgress, signal }: ExportOptions): Promise<Blob> {
  const { preset, range } = scene;
  const canvas = new OffscreenCanvas(preset.width, preset.height);
  const ctx = canvas.getContext("2d", { alpha: false }) as unknown as CanvasRenderingContext2D;
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const video = new CanvasSource(canvas, {
    codec: "avc",
    fullCodecString: videoCodec(preset),
    bitrate: videoBitrate(preset),
    keyFrameInterval: KEYFRAME_SECONDS,
    latencyMode: "quality",
  });
  output.addVideoTrack(video, { frameRate: preset.fps });
  let sound: AudioBufferSource | null = null;
  if (preset.audio && audio) {
    sound = new AudioBufferSource({ codec: "aac", bitrate: AUDIO_BITRATE });
    output.addAudioTrack(sound);
  }
  await output.start();
  try {
    if (sound && audio) await sound.add(sliceAudio(audio, range.start, range.end));
    const total = frameCountFor(preset, range);
    for (let i = 0; i < total; i++) {
      if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
      style.draw(ctx, buildFrame(scene, i));
      await video.add(i / preset.fps, 1 / preset.fps);
      onProgress?.(i + 1, total);
    }
    video.close();
    sound?.close();
    await output.finalize();
  } catch (e) {
    // Release the encoders, whatever went wrong.
    await output.cancel().catch(() => {});
    throw e;
  }
  return new Blob([target.buffer!], { type: "video/mp4" });
}
