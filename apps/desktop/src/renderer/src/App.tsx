import { useEffect, useRef } from "react";

import { MAX_BPM, MIN_BPM, TRACK_COUNT, type LoadedSample, type SamplerParams, type Transport } from "../../shared/sample.ts";
import { installKeyboard } from "./keyboard.ts";
import { installMouse } from "./mouse.ts";
import { DEFAULT_PARAMS, PARAM_TABS, stepCommand } from "./parameters.ts";
import { Framebuffer } from "./screen/gfx.ts";
import { drawArrangement } from "./screen/arrangement.ts";
import { drawSampleEditor } from "./screen/sampleEditor.ts";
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
    let transport: Transport = { playing: false, bpm: 120, bar: 1, beat: 1, metronome: false };
    let tab = 0;
    let track = 0; // the selected track, 0-based
    let view: "sample" | "arrangement" = "sample";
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
        else drawArrangement(fb, { track, names: samples.map((sample) => sample?.name ?? null), transport });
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
    const stopParams = engine.onParams((index, latest) => {
      paramsOf[index] = latest;
      redraw();
    });
    const stopPlayhead = engine.onPlayhead((index, positions) => {
      playheadsOf[index] = positions;
      if (positions.length === 0) latchedOf[index] = false; // the note ended on its own, or was stopped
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
      view = view === "sample" ? "arrangement" : "sample";
      redraw();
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
    const toggleMetronome = () => engine.send(`metronome ${transport.metronome ? "off" : "on"}`);

    const stopKeyboard = installKeyboard(engine, {
      track: () => track,
      selectTab: (step) => view === "sample" && selectTab((tab + step + PARAM_TABS.length) % PARAM_TABS.length),
      adjust(direction, coarse) {
        // Positions are fractions of a file, so they mean nothing until one is loaded.
        if (view === "arrangement") {
          // Up goes to the track above.
          track = Math.min(TRACK_COUNT - 1, Math.max(0, track - direction));
          redraw();
          return;
        }
        if (!samples[track]) return;
        engine.send(`track ${track} ${stepCommand(PARAM_TABS[tab]!, paramsOf[track]!, direction, coarse)}`);
      },
      toggleView,
      togglePlay: (onlyTrack) => (onlyTrack ? toggleTrack() : toggleAll()),
      changeTempo,
      toggleMetronome,
    });

    const stopMouse = installMouse(canvas, {
      enabled: () => view === "sample",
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
      stopParams();
      stopPlayhead();
      stopTransport();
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
