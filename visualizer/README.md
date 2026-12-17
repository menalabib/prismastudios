# Prisma Visualizer

Turns a song into audio-reactive videos in the Prisma Studios look:

| Format | Size | Length | Sound |
|---|---|---|---|
| Reels / TikTok | 1080×1920, 30 fps | a section you choose (default 30 s, up to 90 s) | yes |
| YouTube | 1920×1080, 30 or 60 fps | the whole song | yes |
| Spotify Canvas | 1080×1920, 30 fps | a 3–8 s loop of whole bars | none |

Everything runs in the browser on your Mac; nothing is uploaded. Export needs **Google Chrome on macOS** (WebCodecs H.264 + AAC).

## Run it

```sh
cd visualizer
npm install
npm run dev
```

Then open http://localhost:5179 in Chrome.

## Use it

1. **Song** — drop a WAV, MP3 or M4A. Title, artist and cover art are optional. The app finds the tempo and the loudest 30 s for Reels.
2. **Lyrics** (optional) — paste one line per row (an empty row is an instrumental break; a line in parentheses shows as a softer backing vocal), press **Tap to sync**, and press **Space** as each line starts. **⌫** undoes the last tap, **Esc** stops. Afterwards, type any line's time (like `1:02.35`), click a line to hear it, use **← / →** to nudge it 50 ms (**Shift** for 10 ms), drag its block under the waveform, or select a line and press **Sync from this line** to re-tap from there. Editing the text keeps every timing that still applies. `.lrc` files import and export (as `Title - Lyrics.lrc`).
3. **Format** — pick Reels, YouTube or Canvas. Drag the white handles on the waveform to choose the section. For Canvas, the loop snaps to bars; if they feel off, put the playhead on a downbeat and press **Beat 1 here**, or fix the tempo with **÷2 / ×2**.
4. **Style** — two groups. Art that isn't square opens a crop window first (**Adjust crop** reopens it).
   - **Shaped by your artwork** — they take their colours and imagery from the art:
     - **Prisma Glow** — a living colour field, bokeh and light rays, the cover floating over a spectrum ridge; lyrics light up word by word.
     - **Side A** — the cover as a record sleeve with the record turning beside it; lyrics type out like liner notes.
     - **Pool Light** — the art under water with caustic light and bubbles; lyrics float up into place.
     - **Dunes** — a desert at dusk with blowing sand; lyrics gather from sand and scatter on the wind.
     - **Still Water** — the art mirrored in a dark pool, with ripples on the beat; lyrics rest on the waterline.
     - **Bloom** — a garden grows around the art; lyrics grow in and fall like petals.
   - **Built from the music alone** — no artwork needed; pick a palette (Prisma, Gold, Dusk, Ocean, Ember, Mono, Phosphor, or two colours of your own):
     - **Andalus** — an endless zoom through gold arabesque rosettes, with light waves through the carved screen on the beat; lyrics in a gilded frame, Arabic in Naskh.
     - **Aurora** — northern lights over a lake, pulses racing along the curtains on the beat and shooting stars with the highs; lyrics glow like starlight.
     - **Signal** — a tunnel through the song's own waveform over a neon floor; lyrics typed on the readout.
     - **Ink** — ink swirling through water, with a new drop of colour on each beat; lyrics condense out of smoke and dissolve back into it.
     - **Resonance** — sand on a vibrating plate, shaken into a new Chladni figure by each chord; lyrics are poured in sand as they're sung.
     - **Verse** — each lyric line set as its own full-frame poster, words landing as they're sung. Best with lyrics.
     - **Tracks** — the song pulled apart into voice, instruments and drums, scrolling past a playhead like a studio session, with a record-shaped progress ring and the lyrics set large on a poster above. The three tracks are estimated from the mix (hits, what moves in the mids, what is held), so they follow the music but aren't a perfect separation.
     - **Portrait** — the song paints itself in flowing strokes that stay; the video ends on the finished painting, hung with its label, and Export can save it as a PNG.

   Skipping the art step leaves only the second group available.
5. **Export** — one format, or all three. Files download as `Title - Format.mp4`.

The creation you're working on — song, art, lyrics, settings, step and playhead — is kept in the browser (IndexedDB), so a refresh or a dropped connection picks up where you were. **Start new creation** clears it and goes back to the first step. **Save project** writes a `.prisma.json` backup you can open later (drop the song first).

## Develop

| Command | What it does |
|---|---|
| `npm test` | Unit tests (Vitest): analysis, lyrics, presets, loop seam |
| `npm run e2e` | Browser tests (Playwright, your installed Chrome): determinism, beat reactivity, loop seam, golden frames, and a full export of every format checked with ffprobe |
| `npm run e2e -- --update-snapshots` | Re-record the golden frames after an intended change to the look |
| `npm run stills -- <song.wav> [--style <id>] [--params '{"palette":3}'] [--preset reels\|youtube\|canvas] [--times 12,45] [--cover img] [--lrc file] [--sheet]` | Renders PNG stills in Node to `out/stills`, for checking the look without a browser |
| `npm run build` | Type-check and build static files to `dist/` |

### Layout

- `src/analysis/` — FFT, bands, spectrum, onsets, tempo, beats → a `FeatureTrack` per song
- `src/lyrics/` — LRC parsing and writing, the active line at a time, tap-sync
- `src/presets.ts` — formats, safe areas, section rules, Canvas bar snapping
- `src/render/frame.ts` — everything a style needs for one frame; a pure function of the song, settings and time
- `src/styles/` — style plugins; one file per style (`prism`, `vinyl`, `pool`, `dunes`, `water`, `bloom`, `andalus`, `aurora`, `signal`, `ink`), `common.ts` for what they share, `palette.ts` for colours and a blurred copy of the cover. A new style is a `Style` object added to `styles/index.ts`
- `src/export/encode.ts` — renders every frame and encodes the MP4 (Mediabunny)
- `src/ui/`, `src/main.ts`, `index.html` — the app
- `harness.html`, `src/harness.ts` — a test page the browser tests drive
