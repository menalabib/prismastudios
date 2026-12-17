import logoUrl from "../../assets/img/brand/logo.webp?url";
import faviconUrl from "../../assets/img/brand/favicon-32.png?url";
import { analyzeInBackground } from "./analysis/run";
import { decodeSong, type Song } from "./audio";
import { exportSupport, exportVideo } from "./export/encode";
import { ensureFonts } from "./fonts";
import { parseLrc, serializeLrc } from "./lyrics/lrc";
import { lineAt } from "./lyrics/timeline";
import { TapSync, carryTimes } from "./lyrics/tapsync";
import {
  CANVAS_MAX, CANVAS_MIN, PRESET_IDS, barStarts, beatsAtTempo, frameCountFor, getPreset, loudestStart, snapCanvasRange, validateRange,
} from "./presets";
import { buildFrame, type Scene } from "./render/frame";
import { STYLES, defaultParams, getStyle } from "./styles";
import type { FeatureTrack, Lyrics, Preset, PresetId, Range, StyleParams } from "./types";
import { Backdrop, applyAccents } from "./ui/backdrop";
import { applyCrop, centredSquare, chooseCrop, type Crop } from "./ui/crop";
import { Player } from "./ui/player";
import { coverDataUrl, download, parseProject, type Project } from "./ui/project";
import { clearSession, keepStorage, loadSession, saveSession, type Session } from "./ui/session";
import { Waveform, type WaveLine } from "./ui/waveform";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

// The brand files live in the site's assets, outside this app's folder, so they come in through the bundler.
$<HTMLImageElement>(".brand img").src = logoUrl;
// The logo leads back to the main site; under the dev server the app sits at the root, so it points to the live one.
if (import.meta.env.DEV) $<HTMLAnchorElement>(".brand").href = "https://prismastudios.ca/";
document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = faviconUrl;

const REELS_DEFAULT = 30;

interface State {
  song: Song | null;
  fileName: string;
  track: FeatureTrack | null;
  title: string;
  artist: string;
  cover: ImageBitmap | null;
  coverUrl: string | null;
  preset: PresetId;
  youtubeFps: number;
  style: string;
  params: StyleParams;
  ranges: { reels: Range; canvas: Range };
  bpm: number;
  beatsPerBar: number;
  beatOne: number;
  tap: TapSync;
  syncing: boolean;
  selected: number;
  showSafe: boolean;
}

const state: State = {
  song: null, fileName: "", track: null, title: "", artist: "", cover: null, coverUrl: null,
  preset: "reels", youtubeFps: 30, style: STYLES[0].id, params: defaultParams(STYLES[0]),
  ranges: { reels: { start: 0, end: REELS_DEFAULT }, canvas: { start: 0, end: 6 } },
  bpm: 120, beatsPerBar: 4, beatOne: 0, tap: new TapSync([]), syncing: false, selected: -1, showSafe: false,
};

type Step = "song" | "cover" | "style" | "lyrics" | "studio";
const STEPS: Step[] = ["song", "cover", "style", "lyrics", "studio"];
let step: Step = "song";
const reached = new Set<Step>(["song"]);

const player = new Player();
const preview = $<HTMLCanvasElement>("#preview");
const pctx = preview.getContext("2d", { alpha: false })!;
let exportAbort: AbortController | null = null;
let lastHighlight = -2;
const timeLabel = document.querySelector<HTMLElement>("#time")!;

/* ---------- derived values ---------- */

function preset(id = state.preset): Preset {
  return getPreset(id, state.youtubeFps);
}

function beats(): number[] {
  const t = state.track;
  return t ? beatsAtTempo(t.beats, t.bpm, state.bpm, t.duration) : [];
}

function bars(): number[] {
  return barStarts(beats(), state.beatsPerBar, state.beatOne);
}

function rangeFor(id: PresetId): Range {
  const d = state.track?.duration ?? 0;
  if (id === "youtube") return { start: 0, end: d };
  return state.ranges[id];
}

/** Bumped by every change, so drawing can skip work when nothing has changed. */
let version = 0;
function touch(): void {
  version++;
}

let lyricsCache: { version: number; tap: TapSync; value: Lyrics | null } | null = null;
function lyrics(): Lyrics | null {
  if (lyricsCache && lyricsCache.version === version && lyricsCache.tap === state.tap) return lyricsCache.value;
  const l = state.tap.toLyrics();
  const value = l.lines.length ? l : null;
  lyricsCache = { version, tap: state.tap, value };
  return value;
}

let samplesCache: { buffer: AudioBuffer; value: Scene["audio"] } | null = null;

/** The song's channels, for styles that draw the waveform itself. */
function songSamples(): Scene["audio"] {
  const b = state.song?.buffer;
  if (!b) return null;
  if (samplesCache?.buffer !== b) {
    const left = b.getChannelData(0);
    samplesCache = { buffer: b, value: { left, right: b.numberOfChannels > 1 ? b.getChannelData(1) : left, sampleRate: b.sampleRate } };
  }
  return samplesCache.value;
}

function sceneFor(id: PresetId, overrides: Partial<Scene> = {}): Scene {
  return {
    track: state.track!, beats: beats(), lyrics: lyrics(), preset: preset(id), range: rangeFor(id),
    params: state.params, title: state.title, artist: state.artist, cover: state.cover,
    audio: songSamples(),
    ...overrides,
  };
}

/* ---------- toast ---------- */

let toastTimer = 0;
function toast(message: string, error = false): void {
  const el = $("#toast");
  el.textContent = message;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.hidden = true; }, error ? 7000 : 3500);
}

function fmt(t: number, tenths = true, hundredths = false): string {
  const m = Math.floor(t / 60), s = t - m * 60;
  if (hundredths) return `${m}:${s.toFixed(2).padStart(5, "0")}`;
  return `${m}:${(tenths ? s.toFixed(1) : Math.floor(s).toString()).padStart(tenths ? 4 : 2, "0")}`;
}

/* ---------- song loading ---------- */

/** A project opened before its song, applied when that song arrives. */
let pendingProject: Project | null = null;
/** The art file as dropped, kept until a song arrives to store it with. */
let coverFile: Blob | null = null;
/** The art as uploaded, before cropping, and the square chosen from it. */
let coverSource: ImageBitmap | null = null;
let coverCrop: Crop | null = null;

/** Loads a song: a new file, or the saved creation when resume is given. */
async function loadSong(file: Blob, name: string, resume?: Session): Promise<void> {
  try {
    player.pause();
    updatePlayButton();
    const firstSong = state.track === null;
    if (step === "song") {
      $("#processing").hidden = false;
      $("#processing-text").textContent = resume ? "Picking up where you left off…" : `Listening to “${name.replace(/\.[^.]+$/, "")}”…`;
      document.body.classList.add("processing");
      // Let the listening animation paint before decoding takes the thread.
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)));
    } else {
      toast(`Listening to ${name}…`);
    }
    const song = await decodeSong(await file.arrayBuffer());
    await ensureFonts();
    const track = await analyzeInBackground(song.mono, song.buffer.sampleRate, 30);
    state.song = song;
    state.track = track;
    state.fileName = name;
    state.bpm = Math.round(track.bpm * 10) / 10 || 120;
    state.beatOne = track.beats[0] ?? 0;
    state.beatsPerBar = 4;
    const opened = pendingProject && pendingProject.song.name === name ? pendingProject : null;
    pendingProject = null;
    const project = resume?.project ?? opened;
    if (!project && !firstSong) {
      // A different song starts clean; artist, art and style carry over.
      state.title = "";
      state.tap = new TapSync([]);
      state.selected = -1;
      $<HTMLTextAreaElement>("#lyrics-text").value = "";
    }
    if (!project && state.tap.rows.length === 0) state.tap = tapFrom(rowsFromText(), []);
    state.title ||= name.replace(/\.[^.]+$/, "").replace(/\s*[-_]\s*(final|master|mix|v\d+).*$/i, "");
    defaultRanges();
    player.setBuffer(song.buffer);
    if (project) {
      await applyProject(project);
      renderStyles();
    }
    if (resume?.cover) {
      coverSource = await createImageBitmap(resume.cover);
      coverCrop = resume.coverCrop ?? centredSquare(coverSource.width, coverSource.height);
      state.cover = await applyCrop(coverSource, coverCrop);
      state.coverUrl ??= await coverDataUrl(state.cover);
      coverFile = resume.cover;
      showCover();
    }
    if (!resume) await saveSession({ audio: file, audioName: name, ...(firstSong ? { cover: null } : {}) });
    if (!resume && firstSong && coverFile) await saveSession({ cover: coverFile, coverCrop });
    const summary = `${fmt(track.duration, false)}${track.bpm ? ` · ${Math.round(track.bpm)} BPM` : ""}`;
    $("#song-meta").innerHTML = `<b>${escapeHtml(name)}</b><br>${summary}`;
    $("#cover-eyebrow").textContent = `${state.title || name} · ${summary}`;
    $("#dock").hidden = false;
    ($("#play") as HTMLButtonElement).disabled = false;
    setCoverLook();
    refreshAll();
    player.seek(resume?.playhead ?? 0);
    if (step === "song") {
      $("#processing-text").textContent = resume ? "Welcome back." : `Got it · ${summary}`;
      await new Promise((r) => setTimeout(r, resume ? 700 : 900));
      $("#processing").hidden = true;
      document.body.classList.remove("processing");
    }
    if (resume) {
      const at = STEPS.includes(resume.step as Step) ? (resume.step as Step) : "cover";
      STEPS.slice(0, STEPS.indexOf(at) + 1).forEach((s) => reached.add(s));
      if (resume.project && at !== "studio" && state.cover) reached.add("style");
      go(at === "song" ? "cover" : at);
    } else if (opened) {
      reachAll();
      go("studio");
      toast("Project opened.");
    } else if (firstSong || !state.cover) {
      go("cover");
    } else {
      toast(`Loaded ${name}. Your art and style carried over.`);
    }
    save();
  } catch (e) {
    $("#processing").hidden = true;
    document.body.classList.remove("processing");
    toast(e instanceof Error ? e.message : String(e), true);
  }
}

function defaultRanges(): void {
  const t = state.track!;
  const hook = loudestStart(t.level, t.fps, Math.min(REELS_DEFAULT, t.duration));
  const b = bars();
  const nearestBar = b.length ? b.reduce((best, x) => (Math.abs(x - hook) < Math.abs(best - hook) ? x : best), b[0]) : hook;
  const start = Math.max(0, Math.min(nearestBar, t.duration - REELS_DEFAULT));
  state.ranges.reels = { start, end: Math.min(t.duration, start + REELS_DEFAULT) };
  state.ranges.canvas = snapCanvasRange(start, b) ?? { start, end: Math.min(t.duration, start + 6) };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function loadCover(file: Blob): Promise<void> {
  try {
    const source = await createImageBitmap(file);
    // A photo that isn't square opens the crop window; a square one goes straight in.
    const square = Math.abs(source.width - source.height) <= 2;
    const crop = square ? centredSquare(source.width, source.height) : await chooseCrop(source);
    if (!crop) return;
    coverSource = source;
    coverCrop = crop;
    coverFile = file;
    await useCrop();
    if (step === "song") {
      toast("Got the art. Now drop the song.");
    }
  } catch {
    toast("That image couldn't be read.", true);
  }
}

/** Without art, an artwork style can't be used: move to one that doesn't need it. */
function fitStyleToArt(quiet = false): void {
  if (state.cover || !getStyle(state.style).usesArt) return;
  const alt = STYLES.find((st) => !st.usesArt);
  if (!alt) return;
  state.style = alt.id;
  state.params = defaultParams(alt);
  renderStyles();
  if (!quiet) toast(`Switched to ${alt.name}, which doesn't need album art.`);
}

/** Applies the current crop to the art and keeps it. */
async function useCrop(): Promise<void> {
  if (!coverSource || !coverCrop) return;
  state.cover = await applyCrop(coverSource, coverCrop);
  state.coverUrl = await coverDataUrl(state.cover);
  showCover();
  setCoverLook();
  renderStyles();
  if (state.track) void saveSession({ cover: coverFile, coverCrop });
  save();
}

async function adjustCrop(): Promise<void> {
  if (!coverSource) return;
  const crop = await chooseCrop(coverSource, coverCrop ?? undefined);
  if (!crop) return;
  coverCrop = crop;
  await useCrop();
}

const COUNT_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

/** What the art is for, worded from the styles there are. */
function artLead(): string {
  const shaped = STYLES.filter((st) => st.usesArt).length, free = STYLES.length - shaped;
  const word = (n: number) => COUNT_WORDS[n] ?? String(n);
  const first = word(shaped);
  return `Drag it anywhere on this page, or click to browse. ${first[0].toUpperCase() + first.slice(1)} styles are shaped by your art${free ? `; ${word(free)} don't need it` : ""}.`;
}

function showCover(): void {
  const img = $<HTMLImageElement>("#cover-thumb");
  img.hidden = !state.coverUrl;
  if (state.coverUrl) img.src = state.coverUrl;
  $("#cover-drop").classList.toggle("filled", !!state.coverUrl);
  $("#cover-remove").hidden = !state.coverUrl;
  $("#cover-adjust").hidden = !coverSource;
  $("#adjust-art").hidden = !coverSource;
  // The art step reads differently once there is art, however it arrived.
  const has = !!state.coverUrl;
  $("#cover-heading").textContent = has ? "Beautiful." : "Now, the album art";
  $("#cover-lead").textContent = has
    ? "Your art sets the colours from here on. Drop another to change it, or pick a style."
    : artLead();
  $("#cover-next").hidden = !has;
  $("#cover-skip").hidden = has;
}

/** The page takes on the art's colours, or Prisma's without art. */
function setCoverLook(): void {
  backdrop.setCover(state.cover);
  applyAccents(state.cover);
  document.body.classList.toggle("has-art", !!state.cover);
}

/* ---------- project ---------- */

function project(): Project | null {
  if (!state.track) return null;
  return {
    app: "prisma-visualizer", version: 1,
    song: { name: state.fileName, duration: state.track.duration },
    title: state.title, artist: state.artist, cover: state.coverUrl,
    rows: [...state.tap.rows], times: [...state.tap.timings],
    preset: state.preset, youtubeFps: state.youtubeFps, style: state.style, params: state.params,
    ranges: state.ranges, bpm: state.bpm, beatsPerBar: state.beatsPerBar, beatOne: state.beatOne,
  };
}

let warnedStorage = false;
let saveTimer = 0;

/** Keeps the creation in the browser a moment after each change, so a refresh loses nothing. */
function save(): void {
  touch();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 300);
}

async function saveNow(): Promise<void> {
  clearTimeout(saveTimer);
  const p = project();
  if (!p) return;
  const ok = await saveSession({ project: p, step, playhead: player.time });
  if (!ok && !warnedStorage) {
    warnedStorage = true;
    toast("This browser won't keep the creation, so a refresh would lose it. Use Save project to keep your work.", true);
  }
}

async function applyProject(p: Project): Promise<void> {
  state.title = p.title;
  state.artist = p.artist;
  state.coverUrl = p.cover;
  state.cover = p.cover ? await createImageBitmap(await (await fetch(p.cover)).blob()) : null;
  state.tap = tapFrom(p.rows, p.times);
  state.preset = p.preset;
  state.youtubeFps = p.youtubeFps;
  state.style = getStyle(p.style).id;
  state.params = { ...defaultParams(getStyle(p.style)), ...p.params };
  state.ranges = p.ranges;
  state.bpm = p.bpm;
  state.beatsPerBar = p.beatsPerBar;
  state.beatOne = p.beatOne;
  $<HTMLTextAreaElement>("#lyrics-text").value = p.rows.join("\n");
  showCover();
}

function tapFrom(rows: string[], times: readonly (number | null)[]): TapSync {
  const tap = new TapSync(rows, times);
  tap.startAt(rows.length);
  return tap;
}

/** Row index of each timed line, in the order lyrics() lists them. */
function timedRows(): number[] {
  const rows: number[] = [];
  state.tap.timings.forEach((t, i) => { if (t !== null) rows.push(i); });
  return rows;
}

/* ---------- preview ---------- */

function layoutScreen(): void {
  const wrap = $("#preview-wrap"), screen = $("#screen");
  const p = preset();
  const pad = 24;
  const w = wrap.clientWidth - pad * 2, h = wrap.clientHeight - pad * 2;
  const scale = Math.min(w / p.width, h / p.height);
  const cw = Math.max(1, Math.floor(p.width * scale)), ch = Math.max(1, Math.floor(p.height * scale));
  screen.style.width = `${cw}px`;
  screen.style.height = `${ch}px`;
  // The preview is drawn at the size it shows (at most 1.5× for sharp screens), scaled down further when a style is slow.
  const q = Math.min(1, (ch * Math.min(devicePixelRatio || 1, 1.5) * previewScale) / p.height);
  const pw = Math.round(p.width * q), ph = Math.round(p.height * q);
  if (preview.width !== pw || preview.height !== ph) {
    preview.width = pw;
    preview.height = ph;
  }
  const safe = $("#safe"), s = p.safeArea;
  safe.hidden = !state.showSafe;
  Object.assign(safe.style, {
    left: `${(s.x / p.width) * 100}%`, top: `${(s.y / p.height) * 100}%`,
    width: `${(s.w / p.width) * 100}%`, height: `${(s.h / p.height) * 100}%`,
  });
}

let lastPreview = "";
let previewHoldUntil = 0;
let previewScale = 1;
let slowFrames = 0, fastFrames = 0;

function renderPreview(): void {
  if (!state.track || (step !== "lyrics" && step !== "studio")) return;
  if (performance.now() < previewHoldUntil) return;
  const p = preset();
  const range = rangeFor(state.preset);
  const t = player.time;
  // Outside the section, or while syncing lyrics, show the song as it plays with no intro or loop.
  const inside = t >= range.start && t < range.end && !state.syncing;
  const scene = inside
    ? sceneFor(state.preset)
    : sceneFor(state.preset, { preset: { ...p, intro: false, loop: false }, range: { start: 0, end: state.track.duration } });
  const index = Math.max(0, Math.round((t - scene.range.start) * p.fps));
  // Only draw when the picture would change: a new video frame, an edit, or a new size.
  const key = `${index}|${inside}|${version}|${state.style}|${state.preset}|${preview.width}x${preview.height}`;
  if (key === lastPreview) return;
  lastPreview = key;
  const q = preview.width / p.width;
  pctx.setTransform(q, 0, 0, q, 0, 0);
  const started = performance.now();
  getStyle(state.style).draw(pctx, buildFrame(scene, index));
  adaptPreview(performance.now() - started);
}

/** Lowers the preview's resolution when a style is slow to draw, and raises it again when there's room. Exports are unaffected. */
function adaptPreview(ms: number): void {
  if (!player.playing) return;
  if (ms > 22) { slowFrames++; fastFrames = 0; } else if (ms < 9) { fastFrames++; slowFrames = 0; } else { slowFrames = fastFrames = 0; }
  if (slowFrames >= 4 && previewScale > 0.45) { previewScale = Math.max(0.45, previewScale * 0.8); slowFrames = 0; layoutScreen(); }
  if (fastFrames >= 60 && previewScale < 1) { previewScale = Math.min(1, previewScale * 1.15); fastFrames = 0; layoutScreen(); }
}

function tick(): void {
  if (state.track && player.playing) {
    const range = rangeFor(state.preset);
    const t = player.time;
    if (step === "studio" && !state.syncing && state.preset !== "youtube" && t >= range.end && t < range.end + 1) {
      if (state.preset === "canvas") player.play(range.start);
      else { player.pause(); player.seek(range.start); }
      updatePlayButton();
    }
  }
  renderPreview();
  if (step === "style") renderStyleCards();
  updateTransport();
  requestAnimationFrame(tick);
}

function updateTransport(): void {
  if (!state.track) return;
  const t = player.time;
  const label = fmt(t);
  if (timeLabel.textContent !== label) timeLabel.textContent = label;
  wave.update({
    duration: state.track.duration,
    peaks: state.track.peaks,
    playhead: t,
    range: step !== "studio" || state.preset === "youtube" ? null : state.ranges[state.preset],
    bars: step === "studio" && state.preset === "canvas" ? bars() : [],
    lines: step === "lyrics" || step === "studio" ? waveLines() : [],
    selected: timedRows().indexOf(state.selected),
  });
  highlightLines(t);
}

function updatePlayButton(): void {
  $("#play-icon").setAttribute("d", player.playing ? "M7 5h4v14H7zM13 5h4v14h-4z" : "M7 5l12 7-12 7z");
  $("#play").setAttribute("aria-label", player.playing ? "Pause" : "Play");
}

function togglePlay(): void {
  if (!state.track) return;
  if (player.playing) player.pause();
  else {
    const range = rangeFor(state.preset);
    const t = player.time;
    const sectioned = step === "studio" && state.preset !== "youtube";
    const from = sectioned && (t < range.start - 0.05 || t >= range.end - 0.05) ? range.start : t;
    player.play(t >= state.track.duration - 0.25 ? 0 : from, playRate());
  }
  updatePlayButton();
}

/** Playback speed: the chosen sync speed while syncing lyrics, otherwise normal. */
function playRate(): number {
  return state.syncing ? Number($<HTMLSelectElement>("#sync-rate").value) : 1;
}

/* ---------- waveform ---------- */

function waveLines(): WaveLine[] {
  const l = lyrics();
  if (!l || !state.track) return [];
  const rows = timedRows();
  return l.lines.map((line, i) => ({
    row: rows[i],
    time: line.time,
    end: i + 1 < l.lines.length ? l.lines[i + 1].time : Math.min(state.track!.duration, line.time + 4),
    text: line.text,
  }));
}

const wave = new Waveform($<HTMLCanvasElement>("#wave"), {
  seek(t) { player.seek(t); },
  range(r, done, edge) {
    if (state.preset === "youtube") return;
    touch();
    if (state.preset === "canvas" && done) {
      state.ranges.canvas = (edge === "end" ? snapCanvasEnd(state.ranges.canvas.start, r.end) : snapCanvasRange(r.start, bars())) ?? state.ranges.canvas;
    } else {
      state.ranges[state.preset] = r;
    }
    if (done) { save(); refreshExport(); player.seek(state.ranges[state.preset].start); }
    updateRangeLabel();
  },
  moveLine(i, t, done) {
    touch();
    state.tap.setTime(timedRows()[i], t);
    if (done) { save(); renderLines(); }
  },
  pickLine(i) { selectLine(timedRows()[i], false); },
});

function updateRangeLabel(): void {
  const el = $("#range-label");
  if (!state.track || state.preset === "youtube") { el.textContent = state.track ? `Full song · ${fmt(state.track.duration, false)}` : ""; return; }
  const r = state.ranges[state.preset];
  el.textContent = `${fmt(r.start)} – ${fmt(r.end)} · ${(r.end - r.start).toFixed(1)} s`;
}

/* ---------- lyrics ---------- */

function rowsFromText(): string[] {
  const text = $<HTMLTextAreaElement>("#lyrics-text").value.replace(/\r/g, "");
  const rows = text.split("\n").map((r) => r.trim());
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  // Several blank rows in a row are one break.
  return rows.filter((r, i) => r !== "" || rows[i - 1] !== "");
}

function onLyricsEdited(): void {
  const rows = rowsFromText();
  state.tap = tapFrom(rows, carryTimes(state.tap.rows, state.tap.timings, rows));
  renderLines();
  save();
}

function renderLines(): void {
  touch();
  const list = $("#lines");
  const rows = state.tap.rows, times = state.tap.timings;
  list.replaceChildren(...rows.map((text, i) => {
    const li = document.createElement("li");
    li.dataset.index = String(i);
    li.classList.toggle("gap", text === "");
    li.classList.toggle("selected", i === state.selected);
    li.classList.toggle("next", state.syncing && i === state.tap.index);
    const t = document.createElement("input");
    t.className = "t";
    t.type = "text";
    t.inputMode = "decimal";
    t.spellcheck = false;
    t.placeholder = "—:—";
    t.title = "Type a time, like 1:02.35";
    t.setAttribute("aria-label", `Time of line ${i + 1}`);
    t.value = times[i] !== null ? fmt(times[i]!, true, true) : "";
    t.addEventListener("click", (e) => e.stopPropagation());
    t.addEventListener("keydown", (e) => {
      if (e.key === "Enter") t.blur();
      if (e.key === "Escape") { t.value = times[i] !== null ? fmt(times[i]!, true, true) : ""; t.blur(); }
    });
    t.addEventListener("change", () => setRowTime(i, t.value));
    const s = document.createElement("span");
    s.className = "text";
    s.textContent = text || "(break)";
    li.append(t, s);
    return li;
  }));
  ($("#sync-start") as HTMLButtonElement).disabled = !state.track || rows.length === 0;
  const anyTimed = times.some((t) => t !== null);
  ($("#lrc-export") as HTMLButtonElement).disabled = !anyTimed;
  ($("#sync-clear") as HTMLButtonElement).disabled = !anyTimed || state.syncing;
  $("#sync-start").textContent = state.syncing ? "Stop syncing" : state.selected >= 0 && anyTimed ? "Sync from this line" : anyTimed ? "Sync again" : "Tap to sync";
  $("#sync-banner").hidden = !state.syncing;
  $("#sync-next").textContent = state.syncing ? (state.tap.done ? "All lines synced ✓ — Esc to finish, ⌫ to redo the last" : rows[state.tap.index] || "(break)") : "";
  $("#lyrics-next").textContent = anyTimed ? "Looks good — continue →" : rows.length ? "Continue without times →" : "Skip for now →";
  lastHighlight = -2;
}

/** Parses "1:02.35", "62.35" or "1:02"; null when it isn't a time. */
function parseTime(text: string): number | null {
  const m = text.trim().replace(",", ".").match(/^(?:(\d+):)?(\d+(?:\.\d*)?)$/);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

function setRowTime(i: number, text: string): void {
  if (text.trim() === "") {
    state.tap.clearTime(i);
  } else {
    const t = parseTime(text);
    if (t === null) { toast(`“${text}” isn't a time. Use minutes:seconds, like 1:02.35.`, true); renderLines(); return; }
    const [lo, hi] = state.tap.bounds(i);
    state.tap.setTime(i, t);
    if (t < lo || t > hi) toast(`Line ${i + 1} has to stay between its neighbours, so it's at ${fmt(state.tap.timings[i]!, true, true)}.`);
  }
  save();
  renderLines();
}

function highlightLines(t: number): void {
  const l = lyrics();
  const active = l ? lineAt(l, t) : null;
  const index = active ? timedRows()[active.index] : -1;
  if (index === lastHighlight) return;
  lastHighlight = index;
  $("#lines").querySelectorAll("li").forEach((li, i) => li.classList.toggle("current", i === index));
}

function selectLine(i: number, play = true): void {
  state.selected = i;
  renderLines();
  const time = state.tap.timings[i];
  if (time !== null && time !== undefined && play) player.play(Math.max(0, time - 1), playRate());
  updatePlayButton();
}

function startSync(): void {
  if (state.syncing) { stopSync(); return; }
  if (!state.track) return;
  const rows = rowsFromText();
  state.tap = tapFrom(rows, carryTimes(state.tap.rows, state.tap.timings, rows));
  // Start from the selected line, or the first untimed one, or the top.
  const times = state.tap.timings;
  const firstUntimed = times.findIndex((t) => t === null);
  const from = state.selected >= 0 ? state.selected : firstUntimed > 0 ? firstUntimed : 0;
  state.tap.startAt(from);
  let before = 0;
  for (let k = from - 1; k >= 0; k--) if (times[k] !== null) { before = times[k]!; break; }
  state.syncing = true;
  state.selected = -1;
  player.play(from > 0 ? Math.max(0, before - 0.5) : 0, playRate());
  updatePlayButton();
  renderLines();
}

function stopSync(): void {
  state.syncing = false;
  player.pause();
  updatePlayButton();
  renderLines();
  save();
}

/* ---------- controls ---------- */

function renderPresets(): void {
  const box = $("#presets");
  box.replaceChildren(...PRESET_IDS.map((id) => {
    const p = preset(id);
    const b = document.createElement("button");
    b.className = "preset";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(id === state.preset));
    const shape = document.createElement("span");
    shape.className = "shape";
    const k = 22 / Math.max(p.width, p.height);
    shape.style.width = `${Math.round(p.width * k)}px`;
    shape.style.height = `${Math.round(p.height * k)}px`;
    const label = document.createElement("span");
    const detail = id === "reels" ? "9:16 · section with sound" : id === "youtube" ? "16:9 · full song" : "9:16 · silent 3–8 s loop";
    label.innerHTML = `<strong>${p.label}</strong><small>${p.width}×${p.height} · ${detail}</small>`;
    b.append(shape, label);
    b.addEventListener("click", () => {
      state.preset = id;
      renderPresets();
      refreshAll();
      if (state.track) player.seek(rangeFor(id).start);
      save();
    });
    return b;
  }));
  $("#canvas-tools").hidden = state.preset !== "canvas";
  $("#yt-tools").hidden = state.preset !== "youtube";
}

function renderStyles(): void {
  const sel = $<HTMLSelectElement>("#style");
  sel.replaceChildren(...orderedGroups().map((group) => {
    const og = document.createElement("optgroup");
    og.label = group.art ? (state.cover ? group.title : `${group.title} — needs album art`) : group.title;
    for (const st of STYLES.filter((x) => x.usesArt === group.art)) {
      const o = new Option(st.name, st.id, false, st.id === state.style);
      o.disabled = group.art && !state.cover;
      og.append(o);
    }
    return og;
  }));
  const style = getStyle(state.style);
  $("#save-poster").hidden = style.id !== "portrait";
  const box = $("#params");
  const shown = style.params.filter((spec) => !spec.showIf || (state.params[spec.showIf.key] ?? style.params.find((p) => p.key === spec.showIf!.key)?.default) === spec.showIf.equals);
  box.replaceChildren(...shown.map((spec) => {
    const wrap = document.createElement("div");
    wrap.className = `param ${spec.kind}`;
    const value = state.params[spec.key] ?? spec.default;
    if (spec.kind === "range") {
      const label = document.createElement("label");
      const out = document.createElement("span");
      out.textContent = Number(value).toFixed(2);
      label.append(spec.label, out);
      const input = document.createElement("input");
      Object.assign(input, { type: "range", min: String(spec.min), max: String(spec.max), step: String(spec.step), value: String(value) });
      input.addEventListener("input", () => { state.params = { ...state.params, [spec.key]: Number(input.value) }; touch(); out.textContent = Number(input.value).toFixed(2); });
      input.addEventListener("change", save);
      wrap.append(label, input);
    } else if (spec.kind === "toggle") {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = value !== false;
      input.addEventListener("change", () => { state.params = { ...state.params, [spec.key]: input.checked }; save(); });
      label.append(input, spec.label);
      wrap.append(label);
    } else if (spec.kind === "choice") {
      const label = document.createElement("label");
      label.textContent = spec.label;
      const choices = document.createElement("div");
      choices.className = "choices";
      (spec.choices ?? []).forEach((c, ci) => {
        const b = document.createElement("button");
        b.className = `pill tiny${c === value ? " active" : ""}`;
        if (spec.swatches?.[ci]) {
          const dot = document.createElement("i");
          dot.className = "swatch";
          dot.style.background = spec.swatches[ci];
          b.append(dot);
        }
        b.append(spec.labels?.[ci] ?? String(c));
        b.addEventListener("click", () => { state.params = { ...state.params, [spec.key]: c }; renderStyles(); save(); });
        choices.append(b);
      });
      wrap.append(label, choices);
    } else if (spec.kind === "colour") {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "color";
      input.value = String(value);
      input.addEventListener("input", () => { state.params = { ...state.params, [spec.key]: input.value }; touch(); });
      input.addEventListener("change", save);
      label.append(spec.label, input);
      wrap.append(label);
    }
    return wrap;
  }));
}

let exportNoteGeneration = 0;
async function refreshExport(): Promise<void> {
  const generation = ++exportNoteGeneration;
  const note = $("#export-note");
  const one = $<HTMLButtonElement>("#export"), all = $<HTMLButtonElement>("#export-all");
  if (!state.track) { note.textContent = "Load a song to export."; one.disabled = all.disabled = true; return; }
  const p = preset();
  const problem = validateRange(p, rangeFor(state.preset), state.track.duration) ?? (await exportSupport(p));
  if (generation !== exportNoteGeneration) return;
  const frames = frameCountFor(p, rangeFor(state.preset));
  note.textContent = problem ?? `${p.width}×${p.height}, ${p.fps} fps, ${frames} frames${p.audio ? ", with sound" : ", silent loop"}.`;
  one.disabled = !!problem;
  all.disabled = !state.track;
  one.textContent = `Export ${p.label}`;
}

function refreshAll(): void {
  layoutScreen();
  renderPresets();
  updateRangeLabel();
  renderLines();
  void refreshExport();
  document.querySelectorAll<HTMLInputElement>(".title-input").forEach((i) => { if (i !== document.activeElement) i.value = state.title; });
  document.querySelectorAll<HTMLInputElement>(".artist-input").forEach((i) => { if (i !== document.activeElement) i.value = state.artist; });
  $("#studio-title").textContent = state.title;
  $<HTMLInputElement>("#bpm").value = String(state.bpm);
  $<HTMLSelectElement>("#beats-per-bar").value = String(state.beatsPerBar);
  $<HTMLSelectElement>("#yt-fps").value = String(state.youtubeFps);
  ($("#save-project") as HTMLButtonElement).disabled = !state.track;
}

/** Canvas loop from start to the whole bar nearest end, kept within 3–8 s. */
function snapCanvasEnd(start: number, end: number): Range | null {
  const b = bars().filter((x) => x - start >= CANVAS_MIN - 1e-6 && x - start <= CANVAS_MAX + 1e-6);
  if (!b.length) return null;
  return { start, end: b.reduce((best, x) => (Math.abs(x - end) < Math.abs(best - end) ? x : best), b[0]) };
}

function resnapCanvas(): void {
  state.ranges.canvas = snapCanvasRange(state.ranges.canvas.start, bars()) ?? state.ranges.canvas;
  updateRangeLabel();
  void refreshExport();
  save();
}

/* ---------- export ---------- */

function fileName(p: Preset): string {
  const base = (state.title || state.fileName.replace(/\.[^.]+$/, "") || "visualizer").replace(/[\\/:*?"<>|]+/g, "").trim();
  return `${base} - ${p.label.replace(/\s*\/\s*/g, " ")}.mp4`;
}

async function runExport(ids: PresetId[]): Promise<void> {
  if (!state.track || !state.song) return;
  player.pause();
  updatePlayButton();
  const dialog = $<HTMLDialogElement>("#progress");
  const bar = $("#progress-bar"), text = $("#progress-text"), title = $("#progress-title");
  exportAbort = new AbortController();
  backdrop.paused = true;
  dialog.showModal();
  try {
    await ensureFonts();
    for (const [n, id] of ids.entries()) {
      const p = preset(id);
      const problem = validateRange(p, rangeFor(id), state.track.duration) ?? (await exportSupport(p));
      if (problem) { toast(`${p.label}: ${problem}`, true); continue; }
      title.textContent = ids.length > 1 ? `Exporting ${p.label} (${n + 1} of ${ids.length})` : `Exporting ${p.label}`;
      const started = performance.now();
      const blob = await exportVideo({
        scene: sceneFor(id), style: getStyle(state.style), audio: state.song.buffer, signal: exportAbort.signal,
        onProgress(done, total) {
          bar.style.width = `${(done / total) * 100}%`;
          const elapsed = (performance.now() - started) / 1000;
          const left = (elapsed / done) * (total - done);
          text.textContent = `Frame ${done} of ${total} · about ${Math.ceil(left)} s left`;
        },
      });
      download(blob, fileName(p));
      toast(`Saved “${fileName(p)}” (${(blob.size / 1e6).toFixed(1)} MB).`);
    }
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError")) toast(`Export failed: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    exportAbort = null;
    backdrop.paused = false;
    dialog.close();
    bar.style.width = "0";
  }
}

/** The last frame of the chosen format, full size, as a PNG: Portrait's finished painting, as a print. */
async function savePoster(): Promise<void> {
  if (!state.track) return;
  const button = $<HTMLButtonElement>("#save-poster");
  button.disabled = true;
  try {
    await ensureFonts();
    const p = preset();
    const scene = sceneFor(state.preset);
    const canvas = document.createElement("canvas");
    canvas.width = p.width;
    canvas.height = p.height;
    const ctx = canvas.getContext("2d")!;
    getStyle(state.style).draw(ctx, buildFrame(scene, frameCountFor(p, scene.range) - 1));
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The browser couldn't make the image.");
    const name = `${(state.title || "Portrait").replace(/[\\/:*?"<>|]+/g, "").trim()} - Painting.png`;
    download(blob, name);
    toast(`Saved “${name}”.`);
  } catch (e) {
    toast(`Couldn't save the painting: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    button.disabled = false;
  }
}

/* ---------- wiring ---------- */

function dropZone(zone: HTMLElement, input: HTMLInputElement, accept: (f: File) => boolean, use: (f: File) => void): void {
  input.addEventListener("change", () => { if (input.files?.[0]) use(input.files[0]); input.value = ""; });
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove("over");
    const f = e.dataTransfer?.files[0];
    if (f && accept(f)) use(f);
    else if (f) toast(`${f.name} isn't a file this spot takes.`, true);
  });
}

const isAudio = (f: File) => f.type.startsWith("audio/") || /\.(wav|mp3|m4a|aac|flac|aiff?)$/i.test(f.name);
const isImage = (f: File) => f.type.startsWith("image/");

dropZone($("#song-drop"), $<HTMLInputElement>("#song-file"), isAudio, (f) => void loadSong(f, f.name));
dropZone($("#cover-drop"), $<HTMLInputElement>("#cover-file"), isImage, (f) => void loadCover(f));

// The whole page takes a dropped song or image, with a veil saying what it will do.
let dragDepth = 0;
const veil = $("#drop-veil");
function hideVeil(): void {
  dragDepth = 0;
  veil.classList.remove("on");
  veil.hidden = true;
}
// Capture phase: runs before any drop zone handles the drop and stops it.
document.addEventListener("drop", hideVeil, true);
document.addEventListener("dragend", hideVeil, true);
document.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  dragDepth++;
  const type = e.dataTransfer.items[0]?.type ?? "";
  $("#drop-veil-text").textContent = type.startsWith("image/") ? "Drop your album art" : type.startsWith("audio/") ? "Drop your song" : step === "cover" ? "Drop your album art" : "Drop your song";
  veil.hidden = false;
  requestAnimationFrame(() => veil.classList.add("on"));
});
document.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) hideVeil();
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f && isAudio(f)) void loadSong(f, f.name);
  else if (f && isImage(f)) void loadCover(f);
  else if (f) toast(`${f.name} isn't a song or an image.`, true);
});

$("#cover-remove").addEventListener("click", () => {
  state.cover = null; state.coverUrl = null; coverSource = null; coverCrop = null; coverFile = null;
  showCover(); setCoverLook(); fitStyleToArt(); renderStyles(); void saveSession({ cover: null, coverCrop: null }); save();
});
$("#cover-adjust").addEventListener("click", (e) => { e.preventDefault(); void adjustCrop(); });
$("#adjust-art").addEventListener("click", () => void adjustCrop());
$("#change-art").addEventListener("click", () => $<HTMLInputElement>("#cover-file").click());
$("#change-song").addEventListener("click", () => $<HTMLInputElement>("#song-file").click());
$("#new-creation").addEventListener("click", () => void startNew());
document.querySelectorAll<HTMLInputElement>(".title-input").forEach((input) => input.addEventListener("input", () => {
  state.title = input.value;
  refreshAll();
  save();
}));
document.querySelectorAll<HTMLInputElement>(".artist-input").forEach((input) => input.addEventListener("input", () => {
  state.artist = input.value;
  refreshAll();
  save();
}));
$("#cover-next").addEventListener("click", () => go("style"));
$("#cover-skip").addEventListener("click", () => { fitStyleToArt(true); save(); go("style"); });
$("#lyrics-next").addEventListener("click", () => { if (state.syncing) stopSync(); go("studio"); });
document.querySelectorAll<HTMLButtonElement>("[data-goto]").forEach((b) => b.addEventListener("click", () => {
  const target = b.dataset.goto as Step;
  if (reached.has(target)) go(target);
}));

const volume = $<HTMLInputElement>("#volume");
let lastVolume = Number(localStorage.getItem("prisma-viz:volume") ?? 0.9);
function setVolume(v: number): void {
  volume.value = String(v);
  player.setVolume(v);
  $("#vol-waves").style.opacity = v === 0 ? "0" : v < 0.5 ? "0.5" : "1";
  volume.style.setProperty("--fill", `${v * 100}%`);
  localStorage.setItem("prisma-viz:volume", String(v));
}
setVolume(lastVolume);
volume.addEventListener("input", () => { setVolume(Number(volume.value)); if (Number(volume.value) > 0) lastVolume = Number(volume.value); });
$("#mute").addEventListener("click", () => setVolume(Number(volume.value) > 0 ? 0 : lastVolume || 0.9));

$<HTMLTextAreaElement>("#lyrics-text").addEventListener("input", onLyricsEdited);
$("#sync-start").addEventListener("click", startSync);
$("#sync-clear").addEventListener("click", () => {
  if (!confirm("Clear the times of every line? The lyrics stay.")) return;
  state.tap = new TapSync([...state.tap.rows]);
  state.selected = -1;
  renderLines();
  save();
  toast("Times cleared. Press Tap to sync to start again.");
});
$("#lines").addEventListener("click", (e) => {
  const li = (e.target as HTMLElement).closest("li");
  if (li) selectLine(Number(li.dataset.index));
});
$<HTMLInputElement>("#lrc-file").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  const l = parseLrc(await f.text());
  if (!l.lines.length) { toast("No timed lines in that file.", true); return; }
  state.tap = TapSync.fromLyrics(l);
  $<HTMLTextAreaElement>("#lyrics-text").value = l.lines.map((x) => x.text).join("\n");
  if (l.title && !state.title) state.title = l.title;
  if (l.artist && !state.artist) state.artist = l.artist;
  refreshAll();
  save();
  toast(`Imported ${l.lines.length} timed lines.`);
});
$("#lrc-export").addEventListener("click", () => {
  const l = state.tap.toLyrics({ title: state.title || undefined, artist: state.artist || undefined });
  download(new Blob([serializeLrc(l)], { type: "text/plain" }), `${state.title || "Song"} - Lyrics.lrc`);
});

$("#play").addEventListener("click", togglePlay);
player.onEnded = updatePlayButton;
$<HTMLInputElement>("#show-safe").addEventListener("change", (e) => { state.showSafe = (e.target as HTMLInputElement).checked; layoutScreen(); });

$<HTMLSelectElement>("#style").addEventListener("change", (e) => {
  state.style = (e.target as HTMLSelectElement).value;
  state.params = defaultParams(getStyle(state.style));
  renderStyles();
  save();
});
$<HTMLInputElement>("#bpm").addEventListener("change", (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  if (v >= 40 && v <= 240) { state.bpm = v; resnapCanvas(); }
});
$("#bpm-half").addEventListener("click", () => { state.bpm = Math.round((state.bpm / 2) * 10) / 10; refreshAll(); resnapCanvas(); });
$("#bpm-double").addEventListener("click", () => { state.bpm = Math.round(state.bpm * 2 * 10) / 10; refreshAll(); resnapCanvas(); });
$<HTMLSelectElement>("#beats-per-bar").addEventListener("change", (e) => { state.beatsPerBar = Number((e.target as HTMLSelectElement).value); resnapCanvas(); });
$("#beat-one").addEventListener("click", () => {
  const b = beats();
  const t = player.time;
  state.beatOne = b.length ? b.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), b[0]) : t;
  state.ranges.canvas = snapCanvasRange(state.beatOne, bars()) ?? state.ranges.canvas;
  updateRangeLabel();
  void refreshExport();
  save();
  toast(`Beat 1 set at ${fmt(state.beatOne)}.`);
});
$<HTMLSelectElement>("#yt-fps").addEventListener("change", (e) => { state.youtubeFps = Number((e.target as HTMLSelectElement).value); refreshAll(); save(); });

$("#export").addEventListener("click", () => void runExport([state.preset]));
$("#export-all").addEventListener("click", () => void runExport([...PRESET_IDS]));
$("#save-poster").addEventListener("click", () => void savePoster());
$("#progress-cancel").addEventListener("click", () => exportAbort?.abort());
$<HTMLDialogElement>("#progress").addEventListener("cancel", (e) => { e.preventDefault(); exportAbort?.abort(); });

$("#save-project").addEventListener("click", () => {
  const p = project();
  if (p) download(new Blob([JSON.stringify(p, null, 1)], { type: "application/json" }), `${state.title || "project"}.prisma.json`);
});
$<HTMLInputElement>("#open-project").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = "";
  if (!f) return;
  try {
    const p = parseProject(await f.text());
    if (state.track && (p.song.name !== state.fileName || Math.abs(p.song.duration - state.track.duration) > 0.5)) {
      toast(`This project is for “${p.song.name}”. Drop that song first, then open the project again.`, true);
      return;
    }
    if (!state.track) {
      pendingProject = p;
      toast(`Now drop “${p.song.name}” to continue this project.`);
      return;
    }
    await applyProject(p);
    renderStyles();
    setCoverLook();
    refreshAll();
    reachAll();
    go("studio");
    toast("Project opened.");
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), true);
  }
});

const typing = (el: EventTarget | null) => el instanceof HTMLInputElement && el.type !== "checkbox" && el.type !== "range" || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

document.addEventListener("keydown", (e) => {
  if (exportAbort) return;
  if (e.key === "Escape" && state.syncing) { stopSync(); return; }
  if (typing(e.target) || e.metaKey || e.ctrlKey) return;
  if (e.code === "Space") {
    e.preventDefault();
    if (e.repeat) return;
    if (state.syncing) {
      state.tap.tap(player.time);
      renderLines();
    } else togglePlay();
  } else if (e.key === "Backspace" && state.syncing) {
    e.preventDefault();
    state.tap.undo();
    renderLines();
  } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && state.selected >= 0) {
    e.preventDefault();
    state.tap.nudge(state.selected, (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.01 : 0.05));
    renderLines();
    save();
  }
});

/* ---------- steps ---------- */

const backdrop = new Backdrop($<HTMLCanvasElement>("#backdrop"), () => {
  const t = state.track;
  if (!t || !player.playing) return null;
  const i = Math.min(t.frameCount - 1, Math.max(0, Math.round(player.time * t.fps)));
  return t.spectrum.subarray(i * t.bins, (i + 1) * t.bins);
});

function reachAll(): void {
  STEPS.forEach((s) => reached.add(s));
}

/** Moves to a step: the old one drifts out, the new one rises in, and shared parts follow. */
function go(next: Step): void {
  if (next !== "song" && !state.track) return;
  const prev = step;
  step = next;
  touch();
  // Let the step's entrance play before the preview starts drawing.
  if (prev !== next) previewHoldUntil = performance.now() + 700;
  reached.add(next);
  const forward = STEPS.indexOf(next) >= STEPS.indexOf(prev);
  document.querySelectorAll<HTMLElement>(".step").forEach((el) => {
    const isNext = el.dataset.step === next, isPrev = el.dataset.step === prev && prev !== next;
    el.classList.toggle("active", isNext);
    el.classList.toggle("leaving", isPrev);
    el.classList.toggle("back", !forward);
    if (isPrev) setTimeout(() => el.classList.remove("leaving"), 900);
  });
  document.body.dataset.step = next;
  $("#new-creation").hidden = next === "song";
  // The preview and the lyrics editor live in whichever step shows them.
  const slot = next === "lyrics" ? "#preview-slot-lyrics" : "#preview-slot-studio";
  $(slot).append($("#preview-wrap"));
  $(next === "studio" ? "#lyrics-slot-studio" : "#lyrics-slot-step").append($("#lyrics-panel"));
  if (next === "studio" && lyrics()) ($("#lyrics-drawer") as HTMLDetailsElement).open = false;
  if (next === "style") buildStyleCards();
  if (next !== "lyrics" && state.syncing) stopSync();
  document.querySelectorAll<HTMLButtonElement>("[data-goto]").forEach((b) => {
    const s = b.dataset.goto as Step;
    b.classList.toggle("current", s === next);
    b.classList.toggle("done", reached.has(s) && s !== next);
    b.disabled = !reached.has(s);
  });
  requestAnimationFrame(layoutScreen);
  refreshAll();
  if (state.track) save();
}

/** Clears the creation and returns to the first step, with the Prisma look. */
async function startNew(): Promise<void> {
  if (!confirm("Start a new creation? This one will be cleared — use Save project first if you want to keep it.")) return;
  player.pause();
  updatePlayButton();
  if (state.syncing) stopSync();
  clearTimeout(saveTimer);
  await clearSession();
  const style = STYLES[0];
  Object.assign(state, {
    song: null, fileName: "", track: null, title: "", artist: "", cover: null, coverUrl: null,
    preset: "reels", youtubeFps: 30, style: style.id, params: defaultParams(style),
    ranges: { reels: { start: 0, end: REELS_DEFAULT }, canvas: { start: 0, end: 6 } },
    bpm: 120, beatsPerBar: 4, beatOne: 0, tap: new TapSync([]), syncing: false, selected: -1,
  });
  $<HTMLTextAreaElement>("#lyrics-text").value = "";
  coverFile = null;
  coverSource = null;
  coverCrop = null;
  $("#dock").hidden = true;
  ($("#play") as HTMLButtonElement).disabled = true;
  showCover();
  setCoverLook();
  renderStyles();
  reached.clear();
  reached.add("song");
  go("song");
}

/* ---------- style cards ---------- */

const cardCanvases: { canvas: HTMLCanvasElement; id: string }[] = [];
const cardStart = performance.now();
let cardTurn = 0;

const STYLE_GROUPS: { art: boolean; title: string; note: string }[] = [
  { art: true, title: "Shaped by your artwork", note: "These take their colours, light and imagery from your album art." },
  { art: false, title: "Built from the music alone", note: "No artwork needed: these come from the song itself." },
];

/** The style groups in the order to show them: without art, the groups that don't need it come first. */
function orderedGroups(): typeof STYLE_GROUPS {
  return state.cover ? STYLE_GROUPS : [...STYLE_GROUPS].sort((a, b) => Number(a.art) - Number(b.art));
}

function buildStyleCards(): void {
  const box = $("#style-cards");
  cardCanvases.length = 0;
  let i = 0;
  box.replaceChildren(...orderedGroups().map((group) => {
    const section = document.createElement("section");
    section.className = "style-group";
    const styles = STYLES.filter((st) => st.usesArt === group.art);
    const locked = group.art && !state.cover;
    section.classList.toggle("locked", locked);
    const head = document.createElement("header");
    head.innerHTML = `<h2>${group.title}</h2><p>${locked ? "These need album art." : group.note}</p>`;
    if (locked) {
      const add = document.createElement("button");
      add.className = "pill tiny";
      add.textContent = "Add album art";
      add.addEventListener("click", () => go("cover"));
      head.append(add);
    }
    const grid = document.createElement("div");
    grid.className = "style-cards-row";
    if (!styles.length) {
      const soon = document.createElement("p");
      soon.className = "style-soon";
      soon.textContent = "New styles that don't need artwork are on the way.";
      grid.append(soon);
    }
    for (const style of styles) {
      const card = document.createElement("button");
      card.className = `style-card${style.id === state.style ? " chosen" : ""}`;
      card.style.setProperty("--i", String(i++));
      card.disabled = locked;
      const canvas = document.createElement("canvas");
      canvas.width = 360;
      canvas.height = 640;
      cardCanvases.push({ canvas, id: style.id });
      const text = document.createElement("span");
      text.className = "style-card-text";
      text.innerHTML = `<strong>${escapeHtml(style.name)}</strong><small>${escapeHtml(style.description)}</small><em>${locked ? "Needs album art" : "Use this style →"}</em>`;
      card.append(canvas, text);
      card.addEventListener("click", () => {
        if (state.style !== style.id) {
          state.style = style.id;
          state.params = defaultParams(style);
          renderStyles();
          save();
        }
        go("lyrics");
      });
      grid.append(card);
    }
    section.append(head, grid);
    return section;
  }));
}

/** Draws each card's live preview: the song's hook, silent, looping. */
function renderStyleCards(): void {
  if (!state.track) return;
  const hook = state.ranges.reels;
  const length = Math.min(12, hook.end - hook.start);
  const at = player.playing ? player.time : hook.start + (((performance.now() - cardStart) / 1000) % length);
  // Cards take turns, one per frame, so a page of live previews stays smooth.
  if (!cardCanvases.length) return;
  cardTurn = (cardTurn + 1) % cardCanvases.length;
  for (const { canvas, id } of [cardCanvases[cardTurn]]) {
    const style = getStyle(id);
    const p = preset("reels");
    const scene = sceneFor("reels", {
      preset: { ...p, intro: false, loop: false }, range: { start: 0, end: state.track.duration },
      params: id === state.style ? state.params : defaultParams(style),
    });
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(canvas.width / p.width, 0, 0, canvas.width / p.width, 0, 0);
    style.draw(ctx, buildFrame(scene, Math.round(at * p.fps)));
  }
}

// Phones and browsers without the encoders can preview everything but can't export: say so up front.
const cannotExport = typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined" || matchMedia("(pointer: coarse)").matches;
if (cannotExport && !sessionStorage.getItem("prisma-viz:device-note")) $("#device-note").hidden = false;
$("#device-note-close").addEventListener("click", () => {
  $("#device-note").hidden = true;
  sessionStorage.setItem("prisma-viz:device-note", "1");
});

new ResizeObserver(layoutScreen).observe($("#preview-wrap"));
go("song");
requestAnimationFrame(() => document.body.classList.add("ready"));
keepStorage();
// Keep the playhead too when the tab is hidden or closed.
document.addEventListener("visibilitychange", () => { if (document.hidden) void saveNow(); });
addEventListener("pagehide", () => void saveNow());
void loadSession().then((saved) => {
  if (saved?.audio) void loadSong(saved.audio, saved.audioName ?? "song", saved);
});
renderPresets();
renderStyles();
refreshAll();
requestAnimationFrame(tick);
void ensureFonts();
