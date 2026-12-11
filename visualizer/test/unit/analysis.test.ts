import { describe, expect, it } from "vitest";
import { analyze } from "../../src/analysis/analyze";
import { BAND_COUNT } from "../../src/types";
import { clickTimes, clickTrack, noise, scale, silence, sine } from "../fixtures/synth";

const SR = 48000;

function bandShares(samples: Float32Array): number[] {
  const track = analyze(samples, SR, { fps: 30 });
  const totals = track.bandEnergy.map((band) => band.reduce((s, v) => s + v, 0));
  const sum = totals.reduce((s, v) => s + v, 0);
  return totals.map((t) => t / sum);
}

function beatErrors(bpm: number) {
  const seconds = 20;
  const track = analyze(clickTrack(bpm, seconds, SR), SR, { fps: 60 });
  const errors = clickTimes(bpm, seconds, SR)
    .filter((t) => t >= 2)
    .map((t) => {
      let best = Infinity;
      for (const b of track.beats) if (Math.abs(b - t) < Math.abs(best)) best = b - t;
      return best;
    });
  return { track, errors };
}

describe("analyze", () => {
  it("puts a 60 Hz sine in band 0", () => {
    expect(bandShares(sine(60, 2, SR))[0]).toBeGreaterThan(0.8);
  });

  it("puts a 10 kHz sine in band 5", () => {
    expect(bandShares(sine(10000, 2, SR))[5]).toBeGreaterThan(0.8);
  });

  for (const bpm of [120, 95]) {
    it(`tracks a ${bpm} BPM click track`, () => {
      const { track, errors } = beatErrors(bpm);
      const maxAbs = Math.max(...errors.map(Math.abs));
      const meanErr = errors.reduce((s, e) => s + e, 0) / errors.length;
      console.log(
        `${bpm} BPM: measured ${track.bpm.toFixed(3)} BPM, ${track.beats.length} beats, ` +
          `max |error| ${(maxAbs * 1000).toFixed(2)} ms, mean error ${(meanErr * 1000).toFixed(2)} ms`,
      );
      expect(Math.abs(track.bpm - bpm)).toBeLessThanOrEqual(1);
      for (const e of errors) expect(Math.abs(e)).toBeLessThanOrEqual(0.015);
    });
  }

  it("gives zeros and no events for silence", () => {
    const track = analyze(silence(3, SR), SR, { fps: 30 });
    const all = [track.level, ...track.bands, track.spectrum];
    for (const a of all) expect(a.every((v) => v === 0)).toBe(true);
    for (const a of [track.rms, ...track.bandEnergy, track.peaks, ...all]) {
      expect(a.some((v) => Number.isNaN(v))).toBe(false);
    }
    expect(track.beats).toEqual([]);
    expect(track.onsets).toEqual([]);
    expect(Number.isNaN(track.bpm)).toBe(false);
  });

  it("halves the RMS for a -6 dB copy", () => {
    const x = noise(3, SR, 7);
    const a = analyze(x, SR, { fps: 30 });
    const b = analyze(scale(x, 10 ** (-6 / 20)), SR, { fps: 30 });
    const mean = (v: Float32Array) => v.reduce((s, x) => s + x, 0) / v.length;
    expect(mean(b.rms) / mean(a.rms)).toBeGreaterThan(0.5 * 0.95);
    expect(mean(b.rms) / mean(a.rms)).toBeLessThan(0.5 * 1.05);
  });

  for (const fps of [30, 60]) {
    it(`gives ceil(duration * fps) frames at ${fps} fps`, () => {
      const samples = noise(3.33, SR, 3);
      const track = analyze(samples, SR, { fps });
      const frames = Math.ceil((samples.length / SR) * fps);
      expect(track.frameCount).toBe(frames);
      expect(track.rms.length).toBe(frames);
      expect(track.level.length).toBe(frames);
      expect(track.bandEnergy.length).toBe(BAND_COUNT);
      expect(track.bands.length).toBe(BAND_COUNT);
      for (const band of [...track.bandEnergy, ...track.bands]) expect(band.length).toBe(frames);
      expect(track.spectrum.length).toBe(frames * track.bins);
      expect(track.bins).toBe(64);
      expect(track.peaks.length).toBe(2000);
    });
  }
});
