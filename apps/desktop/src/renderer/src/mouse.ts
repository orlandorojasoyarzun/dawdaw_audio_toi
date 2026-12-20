import { PARAM_TABS } from "./parameters.ts";
import { type EditorView, hitTest, xToFraction } from "./screen/layout.ts";
import { SCREEN_H, SCREEN_W } from "./screen/theme.ts";

/** What the mouse can ask of the screen. The window supplies the state and does the work. */
export interface MouseControls {
  /** False while another screen is showing; the editor's markers and buttons are then not in play. */
  enabled(): boolean;
  /** True while something covers the screen (the shortcut list): the mouse does nothing then. */
  blocked(): boolean;
  /** A click while the editor is not showing, at a point of the 640x360 screen. */
  clickOther(x: number, y: number): void;
  /** What is on screen right now, for working out what the pointer is over. */
  view(): EditorView;
  selectTab(index: number): void;
  toggleLoop(): void;
  togglePlay(): void;
  /** Moves a position marker (tab 0..3 of PARAM_TABS) to a 0..1 point in the file. */
  setPosition(tab: number, fraction: number): void;
}

/** Wires the mouse to the canvas. Returns a function that removes the listeners. */
export function installMouse(canvas: HTMLCanvasElement, controls: MouseControls): () => void {
  // The canvas is stretched to the window, so the scale differs on each axis; this maps a pointer back to the 640x360 screen.
  const toScreen = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * SCREEN_W) / box.width,
      y: ((event.clientY - box.top) * SCREEN_H) / box.height,
    };
  };

  // The marker being dragged, and the last position sent for it. Positions snap to whole screen
  // pixels, so a drag sends at most one command per pixel moved.
  let dragging: { tab: number; lastSent: number } | null = null;

  const drag = (x: number) => {
    if (!dragging) return;
    const fraction = Math.round(xToFraction(Math.round(x)) * 10_000) / 10_000;
    if (fraction === dragging.lastSent) return;
    dragging.lastSent = fraction;
    controls.setPosition(dragging.tab, fraction);
  };

  const down = (event: PointerEvent) => {
    if (event.button !== 0 || controls.blocked()) return;
    const { x, y } = toScreen(event);
    if (!controls.enabled()) {
      controls.clickOther(x, y);
      return;
    }
    const hit = hitTest(controls.view(), x, y);
    if (!hit) return;

    switch (hit.kind) {
      case "tab":
        controls.selectTab(hit.tab);
        if (PARAM_TABS[hit.tab]!.kind === "switch") controls.toggleLoop();
        break;
      case "transport":
        controls.togglePlay();
        break;
      case "marker":
        controls.selectTab(hit.tab); // the keyboard carries on from the marker just grabbed
        dragging = { tab: hit.tab, lastSent: Number.NaN };
        canvas.setPointerCapture(event.pointerId); // keep the drag going outside the window
        drag(x);
        break;
    }
  };

  const move = (event: PointerEvent) => {
    if (controls.blocked()) {
      canvas.style.cursor = "default";
      return;
    }
    if (!controls.enabled()) {
      canvas.style.cursor = "default";
      return;
    }
    const { x, y } = toScreen(event);
    if (dragging) {
      drag(x);
      return;
    }
    const hit = hitTest(controls.view(), x, y);
    canvas.style.cursor = hit?.kind === "marker" ? "ew-resize" : hit ? "pointer" : "default";
  };

  const end = () => {
    dragging = null;
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  return () => {
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", end);
    canvas.removeEventListener("pointercancel", end);
  };
}
