import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import ffprobe from "@ffprobe-installer/ffprobe";

// Exports a 10 s, 120 BPM click track in every preset from branded Chrome, then checks
// each file against the spec's encoding table with ffprobe.
declare global {
  interface Window { viz: any }
}

interface Probe {
  streams: { codec_type: string; codec_name: string; profile?: string; width?: number; height?: number;
    pix_fmt?: string; r_frame_rate?: string; avg_frame_rate?: string; sample_rate?: string; channels?: number; nb_frames?: string }[];
  format: { duration: string };
}

const expected = {
  reels: { width: 1080, height: 1920, fps: 30, audio: true },
  youtube: { width: 1920, height: 1080, fps: 30, audio: true },
  canvas: { width: 1080, height: 1920, fps: 30, audio: false },
} as const;

test.setTimeout(300_000);

for (const [preset, want] of Object.entries(expected)) {
  test(`export ${preset} matches the encoding table`, async ({ page }, info) => {
    await page.goto("/harness.html");
    await page.waitForFunction(() => !!window.viz);
    await page.evaluate(() => window.viz.loadSynth(120, 10));
    const { range, frames } = await page.evaluate((p) => window.viz.setup({ preset: p, title: "Export Test" }), preset);
    const support = await page.evaluate(() => window.viz.support());
    expect(support, "branded Chrome on macOS should have H.264 and AAC encoders").toBeNull();

    const b64: string = await page.evaluate(() => window.viz.export());
    const dir = info.outputPath();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${preset}.mp4`);
    writeFileSync(file, Buffer.from(b64, "base64"));

    const probe = JSON.parse(execFileSync(ffprobe.path, ["-v", "error", "-show_streams", "-show_format", "-count_frames", "-of", "json", file]).toString()) as Probe;
    const video = probe.streams.find((s) => s.codec_type === "video")!;
    const audio = probe.streams.find((s) => s.codec_type === "audio");
    expect(video.codec_name).toBe("h264");
    expect(video.profile).toBe("High");
    expect(video.pix_fmt).toBe("yuv420p");
    expect(video.width).toBe(want.width);
    expect(video.height).toBe(want.height);
    expect(video.r_frame_rate).toBe(`${want.fps}/1`);
    expect(video.avg_frame_rate).toBe(`${want.fps}/1`);
    expect(Number(video.nb_frames)).toBe(frames);
    const length = range.end - range.start;
    expect(Math.abs(Number(probe.format.duration) - length)).toBeLessThanOrEqual(1 / want.fps + 0.03);
    if (want.audio) {
      expect(audio?.codec_name).toBe("aac");
      expect(audio?.profile).toBe("LC");
      expect(audio?.sample_rate).toBe("48000");
      expect(audio?.channels).toBe(2);
    } else {
      expect(audio).toBeUndefined();
    }
    // Fast start: the moov box comes before the media data.
    const bytes = readFileSync(file);
    expect(bytes.indexOf("moov")).toBeGreaterThan(0);
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
  });
}
