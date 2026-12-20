import { useEffect, useRef } from "react";

import { MAX_BPM, MAX_VOLUME_DB, MIN_BPM, MIN_VOLUME_DB, PATTERN_STEPS, TRACK_COUNT, type Channel, type LoadedSample, type Pattern, type SamplerParams, type Transport } from "../../shared/sample.ts";
import { DEFAULT_GENERATOR, GENERATOR_FIELDS, nudge, nudgeSteps, randomCommand, type GeneratorSettings } from "./generator.ts";
import { installKeyboard } from "./keyboard.ts";
import { installMouse } from "./mouse.ts";
import { DEFAULT_PARAMS, PARAM_TABS, stepCommand } from "./parameters.ts";
import { Framebuffer } from "./screen/gfx.ts";
import { drawArrangement, stepAt } from "./screen/arrangement.ts";
import { drawHelp } from "./screen/help.ts";
import { MASTER, STRIPS, drawMixer } from "./screen/mixer.ts";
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
    // True from the moment Space starts a note on a track until the engine reports silence there. The
    // playheads alone are not enough: they take up to 20 ms to show the note, and a quick second
    // press would start another one.
    const latchedOf: boolean[] = Array.from({ length: TRACK_COUNT }, () => false);
    // Optimistic: flips as soon as a key is pressed; the engine's report then confirms it.
    let transport: Transport = { playing: false, bpm: 120, bar: 1, beat: 1, metronome: false, step: 0 };
    // The patterns as the engine last reported them, one per track, and where the editing keys act.
    const patterns: Pattern[] = Array.from({ length: TRACK_COUNT }, () => Array.from({ length: PATTERN_STEPS }, () => null));
    let cursor = 0; // the selected step, 0..15
    let lastNote = 60; // the note a step gets when it is switched on: the last one the user set
    let generator: GeneratorSettings = DEFAULT_GENERATOR;
    let generatorField = 0; // index into GENERATOR_FIELDS
    let tab = 0;
    let track = 0; // the selected track, 0-based
    let view: "sample" | "arrangement" | "mixer" = "sample";
    // The faders as the engine last reported them, and the strip the mixer keys act on (the last one is the master).
    const channels: Channel[] = Array.from({ length: TRACK_COUNT }, () => ({ volumeDb: 0, muted: false, solo: false }));
    let levels: number[] = Array.from({ length: STRIPS }, () => -60);
    let masterDb = 0;
    let strip = 0;
    let helpOpen = false;
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    // The selected track's state, as the Sample screen draws it.
    const current = () => ({
      sample: samples[track]!,
      params: paramsOf[track]!,
      playheads: playheadsOf[track]!,
      tab,
      transport,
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
            transport,
            pattern: patterns[track]!,
            cursor,
            generator,
            generatorField,
          });
        }
        if (helpOpen) drawHelp(fb, window.dawdaw.platform === "darwin" ? "CMD" : "CTRL");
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
    const stopNotice = engine.onNotice((text) => {
      setStatusNotice(text);
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        setStatusNotice(null);
        redraw();
      }, 3000);
      redraw();
    });
    const stopParams = engine.onParams((index, latest) => {
      paramsOf[index] = latest;
      redraw();
    });
    const stopPlayhead = engine.onPlayhead((index, positions) => {
      playheadsOf[index] = positions;
      if (positions.length === 0) latchedOf[index] = false; // the note ended on its own, or was stopped
      redraw();
    });

    const stopPattern = engine.onPattern((index, pattern) => {
      patterns[index] = pattern;
      if (index === track) cursor = Math.min(cursor, pattern.length - 1); // the pattern may have got shorter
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
    const changeVolume = (delta: number) => {
      const current = strip === MASTER ? masterDb : channels[strip]!.volumeDb;
      const db = Math.round(Math.min(MAX_VOLUME_DB, Math.max(MIN_VOLUME_DB, current + delta)) * 10) / 10;
      engine.send(strip === MASTER ? `master volume ${db}` : `track ${strip} volume ${db}`);
    };
    const toggleSolo = () => {
      const index = view === "mixer" ? strip : track;
      if (index === MASTER) return;
      engine.send(`track ${index} solo ${channels[index]!.solo ? "off" : "on"}`);
    };
    const toggleMute = () => {
      const index = view === "mixer" ? strip : track;
      if (index === MASTER) return;
      engine.send(`track ${index} mute ${channels[index]!.muted ? "off" : "on"}`);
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
    const sendStep = (index: number, note: number | null, velocity = 100) => {
      engine.send(note === null ? `track ${track} step ${index} off` : `track ${track} step ${index} ${note} ${velocity}`);
    };
    const toggleStep = (index = cursor) => {
      if (view !== "arrangement") return;
      cursor = index;
      const step = patterns[track]![index];
      sendStep(index, step ? null : lastNote, step?.velocity);
      redraw();
    };
    const moveNote = (semitones: number) => {
      const step = patterns[track]![cursor];
      if (!step) return;
      lastNote = Math.min(127, Math.max(0, step.note + semitones));
      sendStep(cursor, lastNote, step.velocity);
    };

    const stopKeyboard = installKeyboard(engine, {
      track: () => track,
      selectTab(step) {
        if (view === "mixer") {
          strip = (strip + step + STRIPS) % STRIPS;
          if (strip !== MASTER) track = strip; // the other screens follow the selection
          redraw();
        } else if (view === "sample") selectTab((tab + step + PARAM_TABS.length) % PARAM_TABS.length);
        else {
          const length = patterns[track]!.length;
          cursor = (cursor + step + length) % length;
          redraw();
        }
      },
      toggleStep: () => toggleStep(),
      randomize() {
        if (view === "arrangement") engine.send(randomCommand(track, generator));
      },
      nextGeneratorField() {
        if (view !== "arrangement") return;
        generatorField = (generatorField + 1) % GENERATOR_FIELDS.length;
        redraw();
      },
      changeGenerator(direction, coarse) {
        if (view !== "arrangement") return;
        const field = GENERATOR_FIELDS[generatorField]!;
        if (field === "steps") {
          // The pattern length is the selected track's own: the engine applies it and answers with the pattern.
          engine.send(`track ${track} length ${nudgeSteps(patterns[track]!.length, direction, coarse, PATTERN_STEPS)}`);
          return;
        }
        generator = nudge(generator, field, direction, coarse);
        redraw();
      },
      clearPattern() {
        if (view === "arrangement") engine.send(`track ${track} clear`);
      },
      adjust(direction, coarse, alt) {
        if (view === "mixer") {
          changeVolume(direction * (coarse ? 6 : alt ? 0.1 : 1));
          return;
        }
        if (view === "arrangement") {
          if (coarse) {
            moveNote(direction * (alt ? 12 : 1)); // Shift: the note of the step; with Alt, a whole octave
          } else {
            track = Math.min(TRACK_COUNT - 1, Math.max(0, track - direction)); // up goes to the track above
            cursor = Math.min(cursor, patterns[track]!.length - 1); // this track's pattern may be shorter
            redraw();
          }
          return;
        }
        // Positions are fractions of a file, so they mean nothing until one is loaded.
        if (!samples[track]) return;
        engine.send(`track ${track} ${stepCommand(PARAM_TABS[tab]!, paramsOf[track]!, direction, coarse)}`);
      },
      toggleView,
      togglePlay: (onlyTrack) => (onlyTrack ? toggleTrack() : toggleAll()),
      changeTempo,
      toggleMetronome,
      toggleMute,
      toggleSolo,
      toggleHelp() {
        helpOpen = !helpOpen;
        redraw();
      },
      helpOpen: () => helpOpen,
      project: (action) => void engine.runProject(action),
    });

    const stopMouse = installMouse(canvas, {
      enabled: () => view === "sample",
      blocked: () => helpOpen,
      clickOther(x, y) {
        const index = view === "arrangement" ? stepAt(x, y, patterns[track]!.length) : null;
        if (index !== null) toggleStep(index);
      },
      view: current,
      selectTab,
      toggleLoop() {
        if (!samples[track]) return;
        engine.send(`track ${track} ${stepCommand(PARAM_TABS.find((t) => t.kind === "switch")!, paramsOf[track]!, 1, false)}`);
      },
      togglePlay: toggleAll,
      setPosition(index, fraction) {
        if (!samples[track]) return;
        engine.send(`track ${track} set ${PARAM_TABS[index]!.engineName} ${fraction.toFixed(4)}`);
      },
    });

    return () => {
      stopSample();
      stopUnloaded();
      stopNotice();
      clearTimeout(noticeTimer);
      stopParams();
      stopPlayhead();
      stopPattern();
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
