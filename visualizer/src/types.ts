/** Per-video-frame audio features plus event times; produced once per song by analysis. */
export interface FeatureTrack {
  fps: number;
  frameCount: number;          // ceil(duration * fps)
  duration: number;            // seconds
  sampleRate: number;
  rms: Float32Array;           // raw linear RMS per frame
  bandEnergy: Float32Array[];  // BAND_COUNT arrays of raw energy per frame
  level: Float32Array;         // 0..1 loudness per frame, normalised to the song
  flow: Float32Array;          // music time in seconds: runs faster when the song is louder, for motion that follows it
  bands: Float32Array[];       // BAND_COUNT arrays, 0..1 per band, normalised to the song
  bins: number;
  spectrum: Float32Array;      // frameCount * bins, 0..1, attack/release smoothed
  onsets: number[];            // seconds
  beats: number[];             // seconds
  bpm: number;
  peaks: Float32Array;         // waveform overview for the UI
  chroma: Float32Array;        // frameCount * 12: how strongly each note (C = 0) sounds, 0..1, smoothed
  chords: Chord[];             // in time order, the first at 0
  kicks: Kick[];               // kick-drum hits, in time order
  stems: Stems;                // the song estimated as three tracks
}

/** The song estimated as three tracks, each a 0..1 loudness per analysis hop. */
export interface Stems {
  rate: number;          // hops per second
  voice: Float32Array;   // what moves in the mids: the voice and lead
  music: Float32Array;   // what is held: bass and chords
  drums: Float32Array;   // the hits
}

/** A kick-drum hit. */
export interface Kick {
  time: number;     // seconds
  strength: number; // 0..1, against the song's strong kicks
}

/** A stretch of the song held on one chord. */
export interface Chord {
  time: number;   // seconds it starts
  root: number;   // 0..11, C = 0
  minor: boolean;
  level: number;  // mean loudness over its length, 0..1
}

/** The chord at a frame: which one, and how long ago it began. */
export interface ChordAt {
  index: number;  // into FeatureTrack.chords
  root: number;
  minor: boolean;
  since: number;  // seconds
  level: number;
}

export const BAND_COUNT = 6;
export const BAND_EDGES = [20, 150, 400, 1000, 3000, 8000, 16000] as const;

/** One lyric line; an empty text is an instrumental gap that clears the screen. */
export interface LyricLine {
  time: number;
  text: string;
}

export interface Lyrics {
  lines: LyricLine[];
  title?: string;
  artist?: string;
}

export interface ActiveLyric {
  index: number;
  text: string;
  prev: string | null; // the line before, when it ended just now (no gap between)
  next: string | null;
  start: number;       // seconds
  end: number;         // seconds: the next line's time, or the estimated sung end
  until: number;       // seconds: when the line leaves the screen
  handover: boolean;   // the next line takes its place the moment it leaves, with no gap
  progress: number;    // 0..1 across the line
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PresetId = "reels" | "youtube" | "canvas";

export interface Preset {
  id: PresetId;
  label: string;
  width: number;
  height: number;
  fps: number;
  audio: boolean;
  text: boolean;      // title/artist/lyrics allowed
  intro: boolean;     // intro/outro animation
  loop: boolean;      // seamless loop (Canvas)
  minDuration: number;
  maxDuration: number; // Infinity for full song
  safeArea: Rect;     // in pixels
}

/** Features for one video frame, after section and loop handling. */
export interface FrameFeatures {
  level: number;
  bands: number[];       // BAND_COUNT, 0..1
  mood: number[];        // BAND_COUNT, bands averaged over the last fraction of a second, for slow colour
  spectrum: Float32Array; // bins, 0..1
  peaks: Float32Array;    // bins, 0..1: recent maxima falling under gravity, for peak caps
  pulse: number;         // 0..1, peaks on a beat and decays
  beatPhase: number;     // 0..1 position between beats
  beatIndex: number;     // index of the last beat at or before t, -1 before the first
  sinceBeat: number;     // seconds since that beat
  energy: number;        // 0..1, loudness over the last few seconds: verses low, choruses high
  flow: number;          // music time (see FeatureTrack.flow)
  echo: Float32Array;    // bins, the spectrum a moment earlier, for trails
  chroma: Float32Array;  // 12, note strengths, C = 0
  chord: ChordAt;
  kick: number;          // 0..1: jumps on each kick drum by its strength and decays; 0 without drums
  kickIndex: number;     // index of the last kick at or before t, -1 before the first
  sinceKick: number;     // seconds since that kick, Infinity before the first
}

export type StyleParams = Record<string, number | boolean | string>;

/** A short run of the song's own samples around a frame, for styles that draw the waveform. */
export interface FrameSamples {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

export interface Frame {
  index: number;      // frame index within the exported range
  t: number;          // song time, seconds
  local: number;      // seconds since range start
  duration: number;   // range length, seconds
  width: number;
  height: number;
  safeArea: Rect;
  preset: Preset;
  features: FrameFeatures;
  lyric: ActiveLyric | null;
  hasLyrics: boolean; // the song shows lyrics somewhere, so layouts keep room for them
  title: string;
  artist: string;
  cover: CanvasImageSource | null;
  params: StyleParams;
  samples: FrameSamples | null;
  track: FeatureTrack; // the whole song's analysis, for styles that build on everything before this frame
  beats: number[];     // the beats in use
  range: Range;        // the stretch of the song being shown
  lyrics: Lyrics | null; // every line, when lyrics are shown, for styles that plan ahead
}

export interface ParamSpec {
  key: string;
  label: string;
  kind: "range" | "toggle" | "choice" | "colour";
  min?: number;
  max?: number;
  step?: number;
  choices?: number[];
  labels?: string[];  // names shown for choices, in the same order
  swatches?: string[]; // a CSS background per choice, shown as a dot
  showIf?: { key: string; equals: number | boolean | string }; // shown only when another setting has this value
  default: number | boolean | string;
}

export interface Style {
  id: string;
  name: string;
  description: string;
  usesArt: boolean; // shaped by the album art, so it needs some
  params: ParamSpec[];
  draw(ctx: CanvasRenderingContext2D, frame: Frame): void;
}

export interface Range {
  start: number; // seconds
  end: number;
}
