import { useEffect, useRef } from "react";

import type { LoadedSample, SamplerParams } from "../../shared/sample.ts";
import { installKeyboard } from "./keyboard.ts";
import { installMouse } from "./mouse.ts";
import { DEFAULT_PARAMS, PARAM_TABS, stepCommand } from "./parameters.ts";
import { Framebuffer } from "./screen/gfx.ts";
import { drawSampleEditor } from "./screen/sampleEditor.ts";
import { SCREEN_H, SCREEN_W } from "./screen/theme.ts";

export function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const { engine } = window.dawdaw;

    // What the screen shows. Kept outside React state: playheads change ~50 times a second.
    let sample: LoadedSample | null = null;
    let params: SamplerParams = DEFAULT_PARAMS;
    let playheads: number[] = [];
    let tab = 0;
    // True from the moment Space starts a note until the engine reports silence. The playheads
    // alone are not enough: they take up to 20 ms to show the note, and a quick second press
    // would start another one.
    let latched = false;

    const fb = new Framebuffer();
    const image = ctx.createImageData(SCREEN_W, SCREEN_H);

    // Several updates between two frames collapse into one redraw.
    let frameQueued = false;
    const redraw = () => {
      if (frameQueued) return;
      frameQueued = true;
      requestAnimationFrame(() => {
        frameQueued = false;
        drawSampleEditor(fb, { sample, params, playheads, tab });
        fb.toRgba(image.data);
        ctx.putImageData(image, 0, 0);
      });
    };
    redraw();

    const stopSample = engine.onSample((loaded) => {
      sample = loaded;
      playheads = [];
      redraw();
    });
    const stopParams = engine.onParams((latest) => {
      params = latest;
      redraw();
    });
    const stopPlayhead = engine.onPlayhead((positions) => {
      playheads = positions;
      if (positions.length === 0) latched = false; // the note ended on its own, or was stopped
      redraw();
    });

    // What the keyboard and the mouse can both do. Every change to a parameter goes to the engine,
    // which answers with the value it really applied (clamped), and that redraws the screen.
    const selectTab = (index: number) => {
      tab = index;
      redraw();
    };
    const togglePlay = () => {
      if (!sample) return;
      if (latched || playheads.length > 0) {
        latched = false;
        engine.send("noteOff"); // no note number: releases everything, piano keys included
      } else {
        latched = true;
        engine.send("noteOn 60"); // middle C plays the file at its original pitch
      }
    };

    const stopKeyboard = installKeyboard(engine, {
      selectTab: (step) => selectTab((tab + step + PARAM_TABS.length) % PARAM_TABS.length),
      adjust(direction, coarse) {
        // Positions are fractions of a file, so they mean nothing until one is loaded.
        if (!sample) return;
        engine.send(stepCommand(PARAM_TABS[tab]!, params, direction, coarse));
      },
      togglePlay,
    });

    const stopMouse = installMouse(canvas, {
      view: () => ({ sample, params, playheads, tab }),
      selectTab,
      toggleLoop() {
        if (!sample) return;
        engine.send(stepCommand(PARAM_TABS.find((t) => t.kind === "switch")!, params, 1, false));
      },
      togglePlay,
      setPosition(index, fraction) {
        if (!sample) return;
        engine.send(`set ${PARAM_TABS[index]!.engineName} ${fraction.toFixed(4)}`);
      },
    });

    return () => {
      stopSample();
      stopParams();
      stopPlayhead();
      stopKeyboard();
      stopMouse();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;

    // Whole-number scaling only, so pixels stay square and crisp.
    const fit = () => {
      const scale = Math.max(1, Math.floor(Math.min(innerWidth / SCREEN_W, innerHeight / SCREEN_H)));
      canvas.style.width = `${SCREEN_W * scale}px`;
      canvas.style.height = `${SCREEN_H * scale}px`;
    };
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);

  return (
    <main className="screen">
      <canvas ref={canvasRef} width={SCREEN_W} height={SCREEN_H} />
    </main>
  );
}
