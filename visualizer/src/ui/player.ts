/** Plays a decoded song from any position and reports where playback is. */
export class Player {
  private ctx: AudioContext | null = null;
  private node: AudioBufferSourceNode | null = null;
  private startedAt = 0; // context time when playback (re)started
  private offset = 0;    // song time at that moment
  private rate = 1;
  private buffer: AudioBuffer | null = null;
  private gain: GainNode | null = null;
  private volume = 1;
  onEnded: (() => void) | null = null;

  setBuffer(buffer: AudioBuffer): void {
    this.stop();
    this.buffer = buffer;
    this.offset = 0;
  }

  get playing(): boolean {
    return this.node !== null;
  }

  /** Song time being heard now, in seconds: the rendering position less the output latency. */
  get time(): number {
    if (!this.node || !this.ctx) return this.offset;
    const latency = this.ctx.outputLatency || this.ctx.baseLatency || 0;
    return this.offset + Math.max(0, this.ctx.currentTime - this.startedAt - latency) * this.rate;
  }

  play(from: number, rate = 1): void {
    if (!this.buffer) return;
    this.stop();
    this.ctx ??= new AudioContext({ latencyHint: "interactive" });
    void this.ctx.resume();
    if (!this.gain) {
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    }
    const node = this.ctx.createBufferSource();
    node.buffer = this.buffer;
    node.playbackRate.value = rate;
    node.connect(this.gain);
    const start = Math.max(0, Math.min(from, this.buffer.duration));
    node.start(0, start);
    node.onended = () => {
      if (this.node !== node) return;
      // Played to the end: the position is the end itself, so the next play knows to start over.
      this.offset = node.buffer?.duration ?? this.time;
      this.node = null;
      this.onEnded?.();
    };
    this.node = node;
    this.rate = rate;
    this.offset = start;
    this.startedAt = this.ctx.currentTime;
  }

  /** Output level, 0..1, applied smoothly. */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
  }

  /** Stops and keeps the position. */
  pause(): void {
    const t = this.time;
    this.stop();
    this.offset = t;
  }

  seek(t: number): void {
    if (this.playing) this.play(t, this.rate);
    else this.offset = Math.max(0, t);
  }

  private stop(): void {
    if (!this.node) return;
    const node = this.node;
    this.node = null;
    node.onended = null;
    try { node.stop(); } catch { /* already stopped */ }
    node.disconnect();
  }
}
