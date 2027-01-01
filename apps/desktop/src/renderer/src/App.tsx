import { useEffect, useRef } from "react";

import { MAX_BARS, MAX_BPM, MAX_CLIPS, MAX_VOLUME_DB, MIN_BPM, MIN_VOLUME_DB, PATTERN_STEPS, TRACK_COUNT, type Channel, type Clip, type LoadedSample, type Pattern, type PatternStep, type PlayOrder, PLAY_ORDERS, type SamplerParams, type Transport } from "../../shared/sample.ts";
import { DEFAULT_GENERATOR, GENERATOR_FIELDS, nudge, nudgeSteps, randomCommand, type GeneratorSettings } from "./generator.ts";
import { installKeyboard } from "./keyboard.ts";
import { installMouse } from "./mouse.ts";
import { DEFAULT_PARAMS, ENVELOPE_FIELDS, ENVELOPE_TAB, ENV_FILTER_FIELDS, FILTER_FIELDS, FILTER_TAB, LFO_FIELDS, LFO_TAB, PARAM_TABS, SLICE_GRIDS, SLICE_TAB, sliceGrid, stepCommand, stepEnvelope, stepFilter, stepLfo } from "./parameters.ts";
import { Framebuffer } from "./screen/gfx.ts";
import { LFO_PLOT, markerX, xToFraction, type SliceButtonId, adsrFromPointer, adsrShape, filterFromCircle, filterFromPointer, filterShape, lfoAmountAtY, lfoCyclesShown, lfoRateAtX, lfoRing } from "./screen/layout.ts";
import { VISIBLE_BARS, barAtX, clipHitAt, drawArrangement, stepAt, timelineAt } from "./screen/arrangement.ts";
import { applyExportAction, drawExport, EXPORT_ROWS, exportHitAt, exportOptions, initialExport, MAX_EXPORT_BARS, ROW_LEVEL, ROW_NORMALIZE } from "./screen/exportDialog.ts";
import { drawHelp } from "./screen/help.ts";
import { drawPiano, MIDDLE_C, PIANO_HIGHEST_BASE, PIANO_LOWEST_BASE, pianoButtonAt, pianoKeyAt } from "./screen/piano.ts";
import { MASTER, STRIPS, dbAtY, drawMixer, mixerHit } from "./screen/mixer.ts";
import { drawSampleEditor } from "./screen/sampleEditor.ts";
import { setStatusNotice } from "./screen/status.ts";
import { SCREEN_H, SCREEN_W } from "./screen/theme.ts";

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const { engine } = window.dawdaw;

    // What the screen shows. Kept outside React state: playheads change ~50 times a second.
    // One entry per track; the Sample screen shows the selected one.
    const samples: (LoadedSample | null)[] = Array.from({ length: TRACK_COUNT }, () => null);
    const paramsOf: SamplerParams[] = Array.from({ length: TRACK_COUNT }, () => DEFAULT_PARAMS);
    const playheadsOf: number[][] = Array.from({ length: TRACK_COUNT }, () => []);
    const liveCutoffsOf: number[][] = Array.from({ length: TRACK_COUNT }, () => []);
    // True from the moment Space starts a note on a track until the engine reports silence there. The
    // playheads alone are not enough: they take up to 20 ms to show the note, and a quick second
    // press would start another one.
    const latchedOf: boolean[] = Array.from({ length: TRACK_COUNT }, () => false);
    // Optimistic: flips as soon as a key is pressed; the engine's report then confirms it.
    let transport: Transport = { playing: false, bpm: 120, bar: 1, beat: 1, metronome: false, step: 0 };
    // The patterns as the engine last reported them, one per track, and where the editing keys act.
    const patterns: Pattern[] = Array.from({ length: TRACK_COUNT }, () => Array.from({ length: PATTERN_STEPS }, () => null));
    // The clips of each track, by slot. A track with clips plays only those.
    const clips: (Clip | null)[][] = Array.from({ length: TRACK_COUNT }, () => Array.from({ length: MAX_CLIPS }, () => null));
    // Which part of the Arrangement the keys act on, the bar the timeline cursor is on and the first bar shown.
    // Steps can only be edited inside a clip, so it starts on the timeline and falls back there when no clip is under the cursor.
    let focus: "timeline" | "steps" = "timeline";
    let bar = 0;
    let scroll = 0;
    let cursor = 0; // the selected step, 0..15
    let lastNote = 60; // the note a step gets when it is switched on: the last one the user set
    let lastVelocity = 100; // and its velocity, the same way
    let generator: GeneratorSettings = DEFAULT_GENERATOR;
    let generatorField = 0; // index into GENERATOR_FIELDS
    const stepNow: ({ slot: number; step: number } | null)[] = Array.from({ length: TRACK_COUNT }, () => null); // the step each track is playing
    const orders: PlayOrder[] = Array.from({ length: TRACK_COUNT }, () => "forward"); // the order each track plays its steps in
    let tab = 0;
    let envField = 0; // which envelope value the ENV button moves: index into ENVELOPE_FIELDS
    let envTarget = 0; // what the ENV tab edits: 0 the volume's envelope, 1 the filter's
    let grabOffset = { dx: 0, dy: 0 }; // how far the handle being dragged was from the pointer when it was grabbed
    let fltField = 0; // and which filter value the FLT button moves: index into FILTER_FIELDS
    let lfoField = 0; // and which LFO value the LFO button moves: index into LFO_FIELDS
    let sliceSel = 0; // the slice the keyboard moves, 0-based
    let sliceSnap = 0; // the magnet of the slicer: 0 off, or 4, 8, 16 (a grid of quarters, eighths, sixteenths)
    let sliceGridDivision = 16; // the grid the G key made last
    let sliceSens = 0.5; // how sensitive the detector of hits is
    let sliceMade: "manual" | "grid" | "detect" = "manual"; // what made the points: moving the sensitivity detects again only after a detect
    let lfoDrag = { x: 0, phase: 0, peak: 1 }; // where the wave was grabbed: its x, its phase then, and how high its highest point sits
    let track = 0; // the selected track, 0-based
    let view: "sample" | "arrangement" | "mixer" = "sample";
    // The faders as the engine last reported them, and the strip the mixer keys act on (the last one is the master).
    const channels: Channel[] = Array.from({ length: TRACK_COUNT }, () => ({ volumeDb: 0, muted: false, solo: false }));
    let levels: number[] = Array.from({ length: STRIPS }, () => -60);
    let masterDb = 0;
    let strip = 0;
    let helpOpen = false;
    let helpPage = 0;
    // The export dialog: whether it covers the screen, what it edits, whether the engine can write mp3, how far a running export is
    // (null when none runs) and the last thing that went wrong.
    let exportOpen = false;
    const exportState = initialExport();
    let exportMp3 = false;
    let exportProgress: number | null = null;
    let exportMessage: string | null = null;
    // The piano box: whether it covers the screen, the note of its lowest C, how many sources hold each note now (the computer
    // keyboard and the mouse can play the same one), and the note the mouse holds with the track it was sent to.
    let pianoOpen = false;
    let pianoBase = MIDDLE_C;
    const heldNotes = new Map<number, number>();
    let mouseNote: { note: number; track: number } | null = null;
    // Recording from the piano: armed or not, and whether a take runs on into new clips. The engine is told every time either changes.
    let recording = false;
    let advance = false;
    const sendRecord = () => {
      engine.send(!recording ? "record off" : advance ? `record follow ${track}` : "record on");
      redraw();
    };
    const noteHeld = (note: number, on: boolean) => {
      const count = (heldNotes.get(note) ?? 0) + (on ? 1 : -1);
      if (count > 0) heldNotes.set(note, count);
      else heldNotes.delete(note);
      redraw();
    };
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    const notify = (text: string) => {
      setStatusNotice(text);
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        setStatusNotice(null);
        redraw();
      }, 3000);
      redraw();
    };
    const clipsOf = (t: number) => clips[t]!.filter((clip): clip is Clip => clip !== null);
    const clipAt = (t: number, b: number) => clipsOf(t).find((clip) => b >= clip.start && b < clip.start + clip.bars) ?? null;
    // The clip under the timeline cursor on the selected track. Its pattern is the one the steps panel edits;
    // with no clip there, the panel only shows the track's own looping pattern (an old project's), which cannot be edited.
    const editing = () => clipAt(track, bar);
    const shown = () => editing()?.pattern ?? patterns[track]!;
    const target = () => {
      const clip = editing();
      return clip ? `track ${track} clip ${clip.slot}` : `track ${track}`;
    };
    const clampCursor = () => {
      cursor = Math.min(cursor, shown().length - 1); // another pattern, or a shorter one
      if (!editing()) focus = "timeline"; // the clip is gone, or the cursor left it
    };
    const songBars = () => Math.max(0, ...clips.flatMap((list) => list.map((clip) => (clip ? clip.start + clip.bars : 0))));
    const showBar = () => {
      if (bar < scroll) scroll = bar;
      if (bar >= scroll + VISIBLE_BARS) scroll = bar - VISIBLE_BARS + 1;
    };
    // The engine refuses a clip that leaves the timeline or overlaps another; asking first keeps the cursor honest.
    const fits = (t: number, slot: number, start: number, bars: number) =>
      start >= 0 && bars >= 1 && start + bars <= MAX_BARS && !clipsOf(t).some((other) => other.slot !== slot && start < other.start + other.bars && other.start < start + bars);
    // Like fits, but it tells the user why not (the status bar shows 38 characters).
    const place = (t: number, slot: number, start: number, bars: number) => {
      if (fits(t, slot, start, bars)) return true;
      notify(start < 0 || bars < 1 || start + bars > MAX_BARS ? `CLIP MUST STAY IN BARS 1-${MAX_BARS}` : "A CLIP IS ALREADY THERE");
      return false;
    };
    // The selected track's state, as the Sample screen draws it.
    const current = () => ({
      sample: samples[track]!,
      params: paramsOf[track]!,
      playheads: playheadsOf[track]!,
      liveCutoffs: liveCutoffsOf[track]!,
      tab,
      transport,
      envField,
      envTarget,
      fltField,
      lfoField,
      sliceSel,
      sliceGrid: sliceMade === "grid" ? sliceGridDivision : 0,
      sliceSnap,
      sliceSens,
    });

    const fb = new Framebuffer();
    const image = ctx.createImageData(SCREEN_W, SCREEN_H);

    // Several updates between two frames collapse into one redraw.
    let frameQueued = false;
    const redraw = () => {
      if (frameQueued) return;
      frameQueued = true;
      requestAnimationFrame(() => {
        frameQueued = false;
        if (view === "sample") drawSampleEditor(fb, current());
        else if (view === "mixer") {
          drawMixer(fb, { selected: strip, names: samples.map((sample) => sample?.name ?? null), channels, masterDb, levels, transport });
        } else {
          drawArrangement(fb, {
            track,
            names: samples.map((sample) => sample?.name ?? null),
            muted: channels.map((channel) => channel.muted),
            solo: channels.map((channel) => channel.solo),
            transport,
            pattern: shown(),
            clips: clips.map((_, t) => clipsOf(t)),
            bar,
            scroll,
            focus,
            editing: editing(),
            songBars: songBars(),
            cursor,
            // The bar shows only on the pattern that is playing: the clip under the cursor, or the track's own loop.
            playingStep: transport.playing && stepNow[track] && stepNow[track]!.slot === (editing()?.slot ?? -1) ? stepNow[track]!.step : -1,
            order: orders[track]!,
            generator,
            generatorField,
          });
        }
        if (pianoOpen) drawPiano(fb, { track, sample: samples[track]?.name ?? null, base: pianoBase, held: new Set(heldNotes.keys()), recording, advance, playing: transport.playing, bar: transport.bar, beat: transport.beat });
        if (exportOpen) drawExport(fb, { state: exportState, mp3: exportMp3, bpm: transport.bpm, progress: exportProgress, message: exportMessage });
        if (helpOpen) drawHelp(fb, window.dawdaw.platform === "darwin" ? "CMD" : "CTRL", helpPage);
        fb.toRgba(image.data);
        ctx.putImageData(image, 0, 0);
      });
    };
    redraw();

    const stopSample = engine.onSample((index, loaded) => {
      samples[index] = loaded;
      playheadsOf[index] = [];
      redraw();
    });
    const stopUnloaded = engine.onUnloaded((index) => {
      samples[index] = null;
      playheadsOf[index] = [];
      latchedOf[index] = false;
      redraw();
    });
    const stopNotice = engine.onNotice(notify);
    const stopExport = engine.onExport((event) => {
      if (event.state === "progress") exportProgress = event.value;
      else if (event.state === "done") {
        exportProgress = null;
        exportOpen = false;
        notify(`EXPORTED ${event.path.split(/[\\/]/).pop() ?? ""}`.toUpperCase());
      } else {
        exportProgress = null;
        exportMessage = event.state === "cancelled" ? "CANCELLED" : event.message.toUpperCase().slice(0, 41);
      }
      redraw();
    });
    const startExport = async () => {
      if (exportProgress !== null) return;
      exportMessage = null;
      exportProgress = 0; // set before the save dialog opens: a quick export may end before the answer comes back
      redraw();
      const started = await engine.runExport(exportOptions(exportState));
      if (!started && exportProgress === 0) exportProgress = null; // the dialog was cancelled, or the engine would not
      redraw();
    };
    const stopParams = engine.onParams((index, latest) => {
      paramsOf[index] = latest;
      redraw();
    });
    const stopPlayhead = engine.onPlayhead((index, positions) => {
      playheadsOf[index] = positions;
      if (positions.length === 0) latchedOf[index] = false; // the note ended on its own, or was stopped
      redraw();
    });

    // The filter's cutoff of each sounding note, for the ring that moves along the curve of the FLT tab.
    const stopLiveCutoff = engine.onLiveCutoff((index, cutoffs) => {
      liveCutoffsOf[index] = cutoffs;
      if (view === "sample" && index === track && PARAM_TABS[tab]!.kind === "filter") redraw();
    });

    const stopPattern = engine.onPattern((index, pattern) => {
      patterns[index] = pattern;
      if (index === track) clampCursor(); // the pattern may have got shorter
      redraw();
    });
    const stopClip = engine.onClip((index, slot, clip) => {
      clips[index]![slot] = clip;
      if (index === track) clampCursor();
      redraw();
    });
    const stopStepNow = engine.onStepNow((index, now) => {
      stepNow[index] = now;
      if (view === "arrangement" && index === track) redraw();
    });
    const stopOrder = engine.onOrder((index, order) => {
      orders[index] = order;
      redraw();
    });
    const stopChannel = engine.onChannel((index, channel) => {
      channels[index] = channel;
      redraw();
    });
    const stopLevels = engine.onLevels((latest) => {
      levels = latest;
      if (view === "mixer") redraw(); // the meters only matter on that screen
    });
    const stopMaster = engine.onMaster((volumeDb) => {
      masterDb = volumeDb;
      redraw();
    });
    const stopTransport = engine.onTransport((latest) => {
      transport = latest;
      redraw();
    });

    // What the keyboard and the mouse can both do. Every change to a parameter goes to the engine,
    // which answers with the value it really applied (clamped), and that redraws the screen.
    const selectTab = (index: number) => {
      tab = index;
      redraw();
    };
    const toggleView = () => {
      view = view === "sample" ? "arrangement" : view === "arrangement" ? "mixer" : "sample";
      if (view === "mixer") strip = track; // the mixer starts on the track the other screens were on
      redraw();
    };
    // The mixer: a fader moves in dB; the engine clamps it and answers with the value it applied.
    const setVolume = (index: number, db: number) => {
      engine.send(index === MASTER ? `master volume ${db}` : `track ${index} volume ${db}`);
    };
    const changeVolume = (delta: number) => {
      const current = strip === MASTER ? masterDb : channels[strip]!.volumeDb;
      setVolume(strip, Math.round(Math.min(MAX_VOLUME_DB, Math.max(MIN_VOLUME_DB, current + delta)) * 10) / 10);
    };
    const toggleSolo = (index = view === "mixer" ? strip : track) => {
      if (index === MASTER) return;
      engine.send(`track ${index} solo ${channels[index]!.solo ? "off" : "on"}`);
    };
    const toggleMute = (index = view === "mixer" ? strip : track) => {
      if (index === MASTER) return;
      engine.send(`track ${index} mute ${channels[index]!.muted ? "off" : "on"}`);
    };
    // A fader being dragged with the mouse, and the last volume sent for it.
    let faderDrag: { strip: number; lastSent: number } | null = null;
    const dragFader = (y: number) => {
      if (!faderDrag) return;
      const db = dbAtY(y);
      if (db === faderDrag.lastSent) return;
      faderDrag.lastSent = db;
      setVolume(faderDrag.strip, db);
    };
    const toggleTrack = () => {
      if (!samples[track]) return;
      if (latchedOf[track] || playheadsOf[track]!.length > 0) {
        latchedOf[track] = false;
        engine.send(`track ${track} noteOff`); // no note number: releases the whole track, piano keys included
      } else {
        latchedOf[track] = true;
        engine.send(`track ${track} noteOn 60`); // middle C plays the file at its original pitch
      }
    };

    // The clock. Every track that has a sample starts together, sample-exact, when the engine starts it.
    const toggleAll = () => {
      transport = { ...transport, playing: !transport.playing };
      engine.send(transport.playing ? "transport play" : "transport stop");
      redraw();
    };
    const changeTempo = (delta: number) => {
      const bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(transport.bpm) + delta));
      engine.send(`tempo ${bpm}`);
    };
    const toggleMetronome = () => {
      transport = { ...transport, metronome: !transport.metronome };
      engine.send(`metronome ${transport.metronome ? "on" : "off"}`);
      redraw();
    };

    // The pattern of the selected track. Every change goes to the engine, which answers with the
    // pattern as it now is, and that redraws the screen.
    const sendStep = (index: number, note: number | null, velocity = 100, tie = false) => {
      engine.send(note === null ? `${target()} step ${index} off` : `${target()} step ${index} ${note} ${velocity}${tie ? " tie" : ""}`);
    };
    // The slicer. Every change goes to the engine, which answers with the points it kept (sorted, never touching), and that redraws.
    const slicePoints = () => paramsOf[track]!.slices;
    const sliceIndex = () => Math.max(0, Math.min(sliceSel, slicePoints().length - 1));
    const onSliceTab = () => view === "sample" && PARAM_TABS[tab]!.kind === "slice";
    const fraction4 = (value: number) => (Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000).toFixed(4);
    // A screen x as a position in the file, pulled to the nearest line of the grid when the magnet is on and one is within a few pixels.
    const slicePosition = (x: number) => {
      const p = paramsOf[track]!;
      const sample = samples[track];
      let at = xToFraction(Math.round(x));
      if (sliceSnap && sample) {
        const lines = [...sliceGrid(p, sample.seconds, transport.bpm, sliceSnap), p.end];
        const near = lines.reduce((best, line) => (Math.abs(markerX(line) - x) < Math.abs(markerX(best) - x) ? line : best));
        if (Math.abs(markerX(near) - x) <= 6) at = near;
      }
      return at;
    };
    const addSlice = (at: number) => {
      sliceSel = slicePoints().filter((point) => point < at).length; // the new point goes after the ones before it
      sliceMade = "manual";
      engine.send(`track ${track} slices add ${fraction4(at)}`);
      redraw();
      return sliceSel;
    };
    const moveSlice = (index: number, at: number) => {
      sliceSel = index;
      sliceMade = "manual";
      engine.send(`track ${track} slices move ${index} ${fraction4(at)}`);
    };
    const deleteSlice = (index: number) => {
      if (index < 0 || index >= slicePoints().length) return;
      sliceMade = "manual";
      sliceSel = Math.max(0, Math.min(index, slicePoints().length - 2));
      engine.send(`track ${track} slices delete ${index}`);
    };
    const detectSlices = () => {
      sliceMade = "detect";
      sliceSel = 0;
      engine.send(`track ${track} slices detect ${sliceSens.toFixed(2)}`);
    };
    const gridSlices = (division: number) => {
      sliceMade = "grid";
      sliceGridDivision = division;
      sliceSel = 0;
      engine.send(`track ${track} slices grid ${division}`);
    };
    const changeSensitivity = (delta: number) => {
      sliceSens = Math.min(1, Math.max(0, Math.round((sliceSens + delta) * 100) / 100));
      if (sliceMade === "detect" && samples[track]) detectSlices(); // the points follow the knob
      redraw();
    };
    const sliceButton = (id: SliceButtonId) => {
      if (!samples[track]) return;
      selectTab(SLICE_TAB);
      switch (id) {
        case "on":
          engine.send(`track ${track} set slice ${paramsOf[track]!.slice ? 0 : 1}`);
          break;
        case "grid4":
        case "grid8":
        case "grid16":
          gridSlices(Number(id.slice(4)));
          break;
        case "detect":
          detectSlices();
          break;
        case "snap":
          sliceSnap = sliceSnap === 0 ? 4 : sliceSnap === 16 ? 0 : sliceSnap * 2;
          redraw();
          break;
        case "clear":
          sliceMade = "manual";
          engine.send(`track ${track} slices clear`);
          break;
        case "sensDown":
          changeSensitivity(-0.05);
          break;
        case "sensUp":
          changeSensitivity(0.05);
          break;
      }
    };
    const toggleStep = (index = cursor) => {
      if (view !== "arrangement" || !editing()) return; // no clip, no steps
      focus = "steps"; // a click on a step also takes the keys there
      cursor = Math.min(index, shown().length - 1);
      const step = shown()[cursor];
      sendStep(cursor, step ? null : lastNote, lastVelocity);
      redraw();
    };
    // Painting steps with the mouse: a press decides whether the drag switches steps on or off (the opposite of the
    // step pressed), and every step the pointer crosses after that is set the same way.
    // A press on a step that is on waits to see what it is: a click switches it off, a drag up or down sets its
    // velocity, a drag sideways switches off the steps it crosses.
    let paint: { on: boolean; last: number; pending?: { x: number; y: number; step: PatternStep }; velocity?: { from: number; y0: number; sent: number; step: PatternStep } } | null = null;
    const paintTo = (index: number) => {
      if (!paint) return;
      const step = Math.min(index, shown().length - 1);
      const from = paint.last;
      paint.last = step;
      // Steps skipped by a fast drag are painted too, so the line has no holes.
      for (let i = Math.min(from, step); i <= Math.max(from, step); i++) {
        const current = shown()[i];
        if (paint.on && !current) sendStep(i, lastNote, lastVelocity);
        else if (!paint.on && current) sendStep(i, null);
      }
      cursor = step;
      redraw();
    };
    // A clip being dragged with the mouse: its body moves it, its right edge resizes it. `last` is the start (or
    // the length) last sent, so a drag sends one command per bar crossed; `refused` keeps the notice to one per drag.
    let clipDrag: { slot: number; size: boolean; start: number; bars: number; grabBar: number; last: number; refused: boolean } | null = null;
    const dragClip = (x: number) => {
      if (!clipDrag) return;
      const pointer = Math.min(MAX_BARS - 1, Math.max(0, barAtX(x, scroll)));
      const next = clipDrag.size ? Math.max(1, pointer - clipDrag.start + 1) : clipDrag.start + pointer - clipDrag.grabBar;
      if (next === clipDrag.last) return;
      const ok = clipDrag.size ? fits(track, clipDrag.slot, clipDrag.start, next) : fits(track, clipDrag.slot, next, clipDrag.bars);
      if (!ok) {
        // It stays where it last fitted; say why, once.
        if (!clipDrag.refused) place(track, clipDrag.slot, clipDrag.size ? clipDrag.start : next, clipDrag.size ? next : clipDrag.bars);
        clipDrag.refused = true;
        return;
      }
      clipDrag.last = next;
      engine.send(`track ${track} clip ${clipDrag.slot} ${clipDrag.size ? "size" : "move"} ${next}`);
      bar = pointer; // the cursor stays on the clip, under the pointer
      redraw();
    };
    // Enter on the timeline: edit the clip under the cursor, or make a one-bar clip there and edit that.
    const enterClip = () => {
      if (!editing()) {
        const slot = clips[track]!.findIndex((clip) => clip === null);
        if (slot < 0) return notify("NO FREE CLIP SLOT (MAX 32)");
        if (!place(track, slot, bar, 1)) return;
        engine.send(`track ${track} clip ${slot} new ${bar} 1`);
      }
      focus = "steps";
      cursor = 0;
      redraw();
    };
    const moveClip = (delta: number) => {
      const clip = editing();
      if (!clip || !place(track, clip.slot, clip.start + delta, clip.bars)) return;
      engine.send(`track ${track} clip ${clip.slot} move ${clip.start + delta}`);
      bar += delta; // the cursor goes along with the clip
      showBar();
      redraw();
    };
    const resizeClip = (delta: number) => {
      const clip = editing();
      if (clip && place(track, clip.slot, clip.start, clip.bars + delta)) engine.send(`track ${track} clip ${clip.slot} size ${clip.bars + delta}`);
    };
    const duplicateClip = () => {
      const clip = editing();
      if (view !== "arrangement" || !clip) return;
      if (!clips[track]!.includes(null)) return notify("NO FREE CLIP SLOT (MAX 32)");
      if (!place(track, -1, clip.start + clip.bars, clip.bars)) return;
      engine.send(`track ${track} clip ${clip.slot} duplicate`);
      bar = clip.start + clip.bars; // the cursor goes to the copy
      showBar();
      redraw();
    };
    const moveNote = (semitones: number) => {
      const step = shown()[cursor];
      if (!step) return;
      lastNote = Math.min(127, Math.max(0, step.note + semitones));
      sendStep(cursor, lastNote, step.velocity, step.tie);
    };
    // Alt+Up/Down: how hard the step is played. The next steps switched on get the same velocity.
    const changeVelocity = (delta: number) => {
      const step = shown()[cursor];
      if (!step) return;
      lastVelocity = Math.min(127, Math.max(1, step.velocity + delta));
      sendStep(cursor, step.note, lastVelocity, step.tie);
    };
    // L: the step plays the whole sample (a tie) or is a normal note again. On an empty step it makes a tied one.
    const toggleTie = () => {
      if (view !== "arrangement" || focus !== "steps" || !editing()) return;
      const step = shown()[cursor];
      sendStep(cursor, step ? step.note : lastNote, step ? step.velocity : lastVelocity, !step?.tie);
    };

    const stopKeyboard = installKeyboard(engine, {
      track: () => track,
      selectTab(step, coarse) {
        if (view === "arrangement" && focus === "timeline") {
          if (coarse) {
            moveClip(step); // Shift: the clip moves, not just the cursor
          } else {
            bar = Math.min(MAX_BARS - 1, Math.max(0, bar + step));
            showBar();
            clampCursor();
            redraw();
          }
        } else if (view === "mixer") {
          strip = (strip + step + STRIPS) % STRIPS;
          if (strip !== MASTER) track = strip; // the other screens follow the selection
          redraw();
        } else if (view === "sample") selectTab((tab + step + PARAM_TABS.length) % PARAM_TABS.length);
        else {
          const length = shown().length;
          cursor = (cursor + step + length) % length;
          redraw();
        }
      },
      toggleStep() {
        if (onSliceTab()) {
          if (!samples[track]) return;
          // Enter adds a point halfway between the selected slice and the next (the end), or at the start when there is none.
          const points = slicePoints();
          if (points.length === 0) return void addSlice(0);
          const index = sliceIndex();
          const next = index + 1 < points.length ? points[index + 1]! : paramsOf[track]!.end;
          addSlice((points[index]! + next) / 2);
          return;
        }
        if (view === "arrangement" && focus === "timeline") enterClip();
        else toggleStep();
      },
      toggleTie,
      toggleEnvTarget() {
        if (view !== "sample") return;
        envTarget = envTarget === 1 ? 0 : 1;
        envField = 0;
        selectTab(ENVELOPE_TAB);
      },
      randomize() {
        if (view === "arrangement" && focus === "steps" && editing()) engine.send(randomCommand(target(), generator));
      },
      escape() {
        if (view !== "arrangement" || focus === "timeline") return;
        focus = "timeline";
        redraw();
      },
      duplicateClip,
      cycleOrder() {
        if (view !== "arrangement") return;
        const next = PLAY_ORDERS[(PLAY_ORDERS.indexOf(orders[track]!) + 1) % PLAY_ORDERS.length]!;
        engine.send(`track ${track} order ${next}`);
        notify(`TRACK ${track + 1} PLAYS ${next.toUpperCase()}`);
      },
      nextGeneratorField(step = 1) {
        // N goes to the next setting and B back to the one before, both wrapping round.
        const move = (field: number, count: number) => (field + step + count) % count;
        if (onSliceTab()) {
          if (slicePoints().length > 0) sliceSel = move(sliceIndex(), slicePoints().length);
          redraw();
          return;
        }
        if (view === "sample" && PARAM_TABS[tab]!.kind === "envelope") {
          envField = move(envField, envTarget === 1 ? ENV_FILTER_FIELDS.length : ENVELOPE_FIELDS.length);
          redraw();
          return;
        }
        if (view === "sample" && PARAM_TABS[tab]!.kind === "filter") {
          fltField = move(fltField, FILTER_FIELDS.length);
          redraw();
          return;
        }
        if (view === "sample" && PARAM_TABS[tab]!.kind === "lfo") {
          lfoField = move(lfoField, LFO_FIELDS.length);
          redraw();
          return;
        }
        if (view !== "arrangement") return;
        // On the timeline , and . resize the clip, so the settings menu takes the keys over: N moves to the steps of
        // the clip under the cursor (Esc comes back), where , and . change the setting that N picked.
        if (focus === "timeline") {
          if (step < 0) return;
          if (!editing()) return notify("N NEEDS A CLIP: ENTER MAKES ONE");
          focus = "steps";
          cursor = Math.min(cursor, shown().length - 1);
        }
        generatorField = move(generatorField, GENERATOR_FIELDS.length);
        redraw();
      },
      changeGenerator(direction, coarse) {
        if (onSliceTab()) return changeSensitivity(direction * (coarse ? 0.01 : 0.05)); // , and . turn the detector's sensitivity
        if (view !== "arrangement") return;
        if (focus === "timeline") {
          resizeClip(direction); // , and . make the clip shorter or longer
          return;
        }
        const field = GENERATOR_FIELDS[generatorField]!;
        if (field === "steps") {
          // The pattern length is that of the pattern on show: the engine applies it and answers with the pattern.
          engine.send(`${target()} length ${nudgeSteps(shown().length, direction, coarse, PATTERN_STEPS)}`);
          return;
        }
        if (field === "order") {
          // The order is the track's: the engine applies it and answers with the new one.
          const at = PLAY_ORDERS.indexOf(orders[track]!);
          engine.send(`track ${track} order ${PLAY_ORDERS[Math.min(PLAY_ORDERS.length - 1, Math.max(0, at + direction))]!}`);
          return;
        }
        generator = nudge(generator, field, direction, coarse);
        redraw();
      },
      clearPattern() {
        if (onSliceTab()) return deleteSlice(sliceIndex());
        if (view !== "arrangement") return;
        const clip = editing();
        if (focus === "timeline") {
          if (clip) engine.send(`track ${track} clip ${clip.slot} delete`);
          else engine.send(`track ${track} clear`); // a loop pattern left over from before clips
        } else {
          engine.send(`${target()} clear`);
        }
      },
      adjust(direction, coarse, alt) {
        if (view === "mixer") {
          changeVolume(direction * (coarse ? 6 : alt ? 0.1 : 1));
          return;
        }
        if (view === "arrangement") {
          if (coarse) {
            if (focus === "steps") moveNote(direction * (alt ? 12 : 1)); // Shift: the note of the step; with Alt, a whole octave
          } else if (alt && focus === "steps") {
            changeVelocity(direction * 5);
          } else {
            track = Math.min(TRACK_COUNT - 1, Math.max(0, track - direction)); // up goes to the track above
            clampCursor(); // this track's pattern may be shorter
            redraw();
          }
          return;
        }
        // Positions are fractions of a file, so they mean nothing until one is loaded.
        if (!samples[track]) return;
        if (PARAM_TABS[tab]!.kind === "envelope") {
          const step = envTarget === 1 ? stepFilter(ENV_FILTER_FIELDS[envField]!, paramsOf[track]!, direction, coarse) : stepEnvelope(envField, paramsOf[track]!, direction, coarse);
          engine.send(`track ${track} ${step}`);
          return;
        }
        if (PARAM_TABS[tab]!.kind === "filter") {
          engine.send(`track ${track} ${stepFilter(fltField, paramsOf[track]!, direction, coarse)}`);
          return;
        }
        if (PARAM_TABS[tab]!.kind === "lfo") {
          engine.send(`track ${track} ${stepLfo(lfoField, paramsOf[track]!, direction, coarse)}`);
          return;
        }
        if (PARAM_TABS[tab]!.kind === "slice") {
          // UP/DN move the selected point: a thousandth of the file, ten with Shift, a tenth with Alt.
          if (slicePoints().length > 0) moveSlice(sliceIndex(), slicePoints()[sliceIndex()]! + direction * (coarse ? 0.01 : alt ? 0.0001 : 0.001));
          return;
        }
        engine.send(`track ${track} ${stepCommand(PARAM_TABS[tab]!, paramsOf[track]!, direction, coarse)}`);
      },
      sliceKey(key) {
        if (!onSliceTab() || !samples[track]) return;
        if (key === "toggle") sliceButton("on");
        else if (key === "detect") sliceButton("detect");
        else if (key === "snap") sliceButton("snap");
        else if (key === "clear") sliceButton("clear");
        else gridSlices(SLICE_GRIDS[(SLICE_GRIDS.findIndex((d) => d === sliceGridDivision) + 1) % SLICE_GRIDS.length]!); // G goes 1/4, 1/8, 1/16, 1/4...
      },
      toggleView,
      togglePlay: (onlyTrack) => (onlyTrack ? toggleTrack() : toggleAll()),
      changeTempo,
      toggleMetronome,
      toggleMute,
      toggleSolo,
      toggleExport() {
        if (pianoOpen || helpOpen || exportProgress !== null) return;
        exportOpen = !exportOpen;
        if (exportOpen) {
          // The range starts as the whole song, or four bars when there are no clips yet.
          exportState.first = 1;
          exportState.last = Math.min(MAX_EXPORT_BARS, songBars() > 0 ? songBars() : 4);
          exportMessage = null;
          void engine.exportFormats().then((formats) => {
            exportMp3 = formats.includes("mp3");
            redraw();
          });
        }
        redraw();
      },
      exportOpen: () => exportOpen,
      exportKey(key, big) {
        if (key === "escape") {
          if (exportProgress !== null) engine.cancelExport();
          else exportOpen = false;
        } else if (exportProgress === null) {
          if (key === "enter") void startExport();
          else if (key === "up" || key === "down") {
            let row = Math.min(EXPORT_ROWS - 1, Math.max(0, exportState.row + (key === "down" ? 1 : -1)));
            if (row === ROW_LEVEL && !exportState.normalize) row = ROW_NORMALIZE; // the level is out of reach while it does nothing
            exportState.row = row;
          } else applyExportAction(exportState, { kind: "step", row: exportState.row, dir: key === "right" ? 1 : -1, big }, exportMp3);
        }
        redraw();
      },
      toggleHelp() {
        helpOpen = !helpOpen;
        helpPage = 0;
        redraw();
      },
      helpOpen: () => helpOpen,
      togglePiano() {
        pianoOpen = !pianoOpen;
        if (!pianoOpen && recording) {
          recording = false; // closing the piano ends the take
          sendRecord();
        }
        redraw();
      },
      toggleRecord() {
        recording = !recording;
        sendRecord();
      },
      toggleAdvance() {
        advance = !advance;
        if (recording) sendRecord();
        else redraw();
      },
      pianoOpen: () => pianoOpen,
      pianoBase: () => pianoBase,
      shiftOctave(direction) {
        pianoBase = Math.min(PIANO_HIGHEST_BASE, Math.max(PIANO_LOWEST_BASE, pianoBase + direction * 12));
        redraw();
      },
      noteHeld,
      turnHelpPage() {
        helpPage++;
        redraw();
      },
      project: (action) => void engine.runProject(action),
      undo(way) {
        if (pianoOpen || helpOpen || exportOpen) return;
        void (way === "undo" ? engine.undo() : engine.redo()).then((done) => notify(done ? (way === "undo" ? "UNDO" : "REDO") : way === "undo" ? "NOTHING TO UNDO" : "NOTHING TO REDO"));
      },
    });

    const stopMouse = installMouse(canvas, {
      enabled: () => view === "sample",
      blocked: () => helpOpen,
      modal: () => pianoOpen || exportOpen,
      pressModal(x, y) {
        if (exportOpen) {
          const hit = exportProgress === null ? exportHitAt(exportState, exportMp3, x, y) : null;
          if (hit?.kind === "export") void startExport();
          else if (hit) applyExportAction(exportState, hit.action, exportMp3);
          redraw();
          return false;
        }
        const button = pianoButtonAt(x, y);
        if (button === "rec") {
          recording = !recording;
          sendRecord();
          return false;
        }
        if (button === "mode") {
          advance = !advance;
          if (recording) sendRecord();
          else redraw();
          return false;
        }
        const note = pianoKeyAt(x, y, pianoBase);
        if (note === null) return false;
        mouseNote = { note, track };
        engine.send(`track ${track} noteOn ${note}`);
        noteHeld(note, true);
        return true;
      },
      dragModal(x, y) {
        const note = pianoKeyAt(x, y, pianoBase);
        if (!mouseNote || note === null || note === mouseNote.note) return; // sliding off the keys keeps the note
        engine.send(`track ${mouseNote.track} noteOff ${mouseNote.note}`);
        noteHeld(mouseNote.note, false);
        mouseNote = { note, track: mouseNote.track };
        engine.send(`track ${mouseNote.track} noteOn ${note}`);
        noteHeld(note, true);
      },
      releaseModal() {
        if (!mouseNote) return;
        engine.send(`track ${mouseNote.track} noteOff ${mouseNote.note}`);
        noteHeld(mouseNote.note, false);
        mouseNote = null;
      },
      cursorModal: (x, y) => (exportOpen ? (exportProgress === null && exportHitAt(exportState, exportMp3, x, y) ? "pointer" : "default") : pianoKeyAt(x, y, pianoBase) === null && pianoButtonAt(x, y) === null ? "default" : "pointer"),
      pressOther(x, y) {
        if (view === "mixer") {
          const hit = mixerHit(x, y);
          if (!hit) return false;
          strip = hit.strip;
          if (hit.kind === "mute") toggleMute(hit.strip);
          else if (hit.kind === "solo") toggleSolo(hit.strip);
          else if (hit.kind === "fader") {
            faderDrag = { strip: hit.strip, lastSent: Number.NaN };
            dragFader(y);
          }
          redraw();
          return hit.kind === "fader";
        }
        const index = view === "arrangement" ? stepAt(x, y, shown().length) : null;
        if (view === "arrangement" && index === null) {
          // The timeline: a click puts the cursor on that track and bar, like the arrow keys.
          const spot = timelineAt(x, y, scroll);
          if (spot) {
            track = spot.track;
            if (spot.bar !== null) bar = Math.min(MAX_BARS - 1, spot.bar);
            focus = "timeline";
            clampCursor();
            redraw();
          }
          const grip = clipHitAt(x, y, scroll, clips.map((_, t) => clipsOf(t)));
          if (!grip) return false;
          clipDrag = { slot: grip.clip.slot, size: grip.edge, start: grip.clip.start, bars: grip.clip.bars, grabBar: barAtX(x, scroll), last: grip.edge ? grip.clip.bars : grip.clip.start, refused: false };
          return true;
        }
        if (index === null || !editing()) return false; // no clip, no steps
        focus = "steps"; // a click on a step also takes the keys there
        const step = shown()[index];
        if (step) {
          paint = { on: false, last: index, pending: { x, y, step } };
          cursor = index;
          redraw();
        } else {
          paint = { on: true, last: index };
          paintTo(index);
        }
        return true;
      },
      releaseOther() {
        if (paint?.pending) sendStep(paint.last, null); // a click on a step that is on: off
        paint = null;
        faderDrag = null;
        clipDrag = null;
      },
      dragOther(x, y) {
        if (clipDrag) dragClip(x);
        else if (paint) {
          if (paint.pending) {
            const { x: x0, y: y0, step } = paint.pending;
            if (Math.max(Math.abs(x - x0), Math.abs(y - y0)) < 3) return; // still a click, maybe
            paint.pending = undefined;
            if (Math.abs(y - y0) > Math.abs(x - x0)) paint.velocity = { from: step.velocity, y0, sent: step.velocity, step };
            else paintTo(paint.last); // sideways: the step pressed goes off too, and so do the ones crossed from here
          }
          if (paint.velocity) {
            const { from, y0, step } = paint.velocity;
            const velocity = Math.min(127, Math.max(1, Math.round(from + (y0 - y) * 3))); // about 3 per pixel; up is harder
            if (velocity !== paint.velocity.sent) {
              paint.velocity.sent = velocity;
              lastVelocity = velocity;
              sendStep(paint.last, step.note, velocity, step.tie);
            }
            return;
          }
          const index = stepAt(x, y, shown().length, true);
          if (index !== null) paintTo(index);
        } else dragFader(y);
      },
      cursorOther(x, y) {
        if (view === "mixer") return mixerHit(x, y)?.kind === "fader" ? "ns-resize" : mixerHit(x, y)?.kind === "strip" ? "default" : "pointer";
        if (view !== "arrangement") return "default";
        const grip = clipHitAt(x, y, scroll, clips.map((_, t) => clipsOf(t)));
        if (grip) return grip.edge ? "ew-resize" : "move";
        return stepAt(x, y, shown().length) !== null && editing() ? "pointer" : "default";
      },
      doubleClickOther(x, y) {
        if (view === "arrangement") {
          // A double click on the timeline does what Enter does: edit the clip there, or make a one-bar clip and edit that.
          const spot = timelineAt(x, y, scroll);
          if (spot?.bar != null && stepAt(x, y, shown().length) === null) enterClip();
          return;
        }
        if (view !== "mixer") return;
        const hit = mixerHit(x, y);
        if (hit?.kind === "fader") setVolume(hit.strip, 0); // back to unity
      },
      view: current,
      selectTab,
      toggleLoop() {
        if (!samples[track]) return;
        engine.send(`track ${track} ${stepCommand(PARAM_TABS.find((t) => t.kind === "switch")!, paramsOf[track]!, 1, false)}`);
      },
      togglePlay: toggleAll,
      setEnvelope(handle, x, y, filter, top, grab) {
        if (!samples[track]) return;
        const view = current();
        // The handle keeps the distance it had from the pointer when it was grabbed: its value follows the pointer's movement,
        // so grabbing it a few pixels off its centre does not make it jump.
        if (grab) {
          const corner = [1, 2, 4][handle]!;
          const point = top ? adsrShape(view).points[corner]! : filterShape(view)!.points[corner]!;
          grabOffset = { dx: point.x - grab.x, dy: point.y - grab.y };
        }
        const ax = x + grabOffset.dx;
        const ay = y + grabOffset.dy;
        const press = grab !== undefined; // the first call, at the press: nothing moves until the pointer does
        if (top) {
          // The editor of the ENV tab, for the volume's envelope or the filter's. The keyboard carries on from the handle just
          // grabbed: the attack (the amount too, for the filter), the decay or the release.
          selectTab(ENVELOPE_TAB);
          envField = filter ? [1, 2, 4][handle]! : [0, 1, 3][handle]!;
          if (press) return redraw();
          for (const { name, value } of adsrFromPointer(view, handle, ax, ay)) engine.send(`track ${track} set ${name} ${value.toFixed(3)}`);
          return;
        }
        selectTab(FILTER_TAB); // the curve over the overview, on the FLT tab: the amount, the decay or the release
        fltField = [3, 5, 7][handle]!;
        if (press) return redraw();
        for (const { name, value } of filterFromPointer(view, handle, ax, ay)) {
          engine.send(`track ${track} set ${name} ${name === "cutoff" ? value.toFixed(1) : value.toFixed(3)}`); // the engine's allow-list wants one decimal for Hz
        }
      },
      setEnvTarget(filter) {
        envTarget = filter ? 1 : 0;
        envField = 0;
        redraw();
      },
      setCutoff(x, y) {
        if (!samples[track]) return;
        selectTab(FILTER_TAB);
        fltField = 1; // the keyboard carries on from the circle: the cutoff, and N goes on to the resonance
        if (paramsOf[track]!.filter === 0) engine.send(`track ${track} set filter 1`); // grabbing the circle turns the filter on, as a low pass
        const { cutoff, resonance } = filterFromCircle(x, y);
        engine.send(`track ${track} set cutoff ${cutoff.toFixed(1)}`);
        engine.send(`track ${track} set resonance ${resonance.toFixed(3)}`);
      },
      setLfo(name, value) {
        if (!samples[track]) return;
        selectTab(LFO_TAB);
        lfoField = Math.max(0, LFO_FIELDS.findIndex((field) => field.engineName === (name === "lfoDivision" ? "lfoRate" : name)));
        engine.send(`track ${track} set ${name} ${value}`);
      },
      dragLfoWave(x, y, begin) {
        if (!samples[track]) return;
        const p = paramsOf[track]!;
        if (begin) lfoDrag = { x, phase: p.lfoPhase, peak: lfoRing(p).peak };
        selectTab(LFO_TAB);
        lfoField = 2; // the keyboard carries on from the wave: the amount, and N goes on to the others
        // Sideways: the wave follows the pointer, so its phase moves the other way (the window spans the width).
        const shift = (lfoCyclesShown(p) * (x - lfoDrag.x)) / (LFO_PLOT.w - 1);
        const phase = (((lfoDrag.phase - shift) % 1) + 1) % 1;
        engine.send(`track ${track} set lfoAmount ${lfoAmountAtY(y, lfoDrag.peak).toFixed(3)}`);
        engine.send(`track ${track} set lfoPhase ${phase.toFixed(4)}`);
      },
      setLfoRate(x) {
        if (!samples[track]) return;
        selectTab(LFO_TAB);
        lfoField = 4;
        engine.send(`track ${track} set lfoRate ${lfoRateAtX(x).toFixed(2)}`);
      },
      setFilterType(type) {
        if (!samples[track]) return;
        selectTab(FILTER_TAB);
        fltField = 0;
        engine.send(`track ${track} set filter ${type}`);
      },
      sliceButton,
      // A press on the waveform of the SL tab: a point to grab (`index`), or an empty spot where one is added. Returns the slice being dragged.
      pressSlice(index, x) {
        if (!samples[track]) return null;
        selectTab(SLICE_TAB);
        if (index === null) return addSlice(slicePosition(x));
        sliceSel = index;
        redraw();
        return index;
      },
      dragSlice(index, x) {
        moveSlice(index, slicePosition(x));
      },
      deleteSlice(index) {
        deleteSlice(index);
      },
      setPosition(index, fraction) {
        if (!samples[track]) return;
        engine.send(`track ${track} set ${PARAM_TABS[index]!.engineName} ${fraction.toFixed(4)}`);
      },
    });

    return () => {
      stopSample();
      stopUnloaded();
      stopNotice();
      stopOrder();
      stopStepNow();
      stopExport();
      clearTimeout(noticeTimer);
      stopParams();
      stopPlayhead();
      stopLiveCutoff();
      stopPattern();
      stopClip();
      stopTransport();
      stopChannel();
      stopMaster();
      stopLevels();
      stopKeyboard();
      stopMouse();
    };
  }, []);

  return (
    <main className="screen">
      <canvas ref={canvasRef} width={SCREEN_W} height={SCREEN_H} />
    </main>
  );
}
