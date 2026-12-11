import type { FeatureTrack } from "../types";
import { analyze } from "./analyze";

/** Analyses in a worker; falls back to this thread if workers aren't available. */
export function analyzeInBackground(samples: Float32Array, sampleRate: number, fps: number): Promise<FeatureTrack> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  } catch {
    return Promise.resolve(analyze(samples, sampleRate, { fps }));
  }
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<FeatureTrack>) => { worker.terminate(); resolve(e.data); };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || "Analysis failed")); };
    // A copy goes to the worker, so the song's own samples stay usable here.
    const copy = samples.slice();
    worker.postMessage({ samples: copy, sampleRate, fps }, [copy.buffer]);
  });
}
