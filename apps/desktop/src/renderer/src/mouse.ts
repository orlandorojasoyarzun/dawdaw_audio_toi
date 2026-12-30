import { PARAM_TABS } from "./parameters.ts";
import { type EditorView, hitTest, type SliceButtonId, xToFraction } from "./screen/layout.ts";
import { SCREEN_H, SCREEN_W } from "./screen/theme.ts";

/** What the mouse can ask of the screen. The window supplies the state and does the work. */
export interface MouseControls {
  /** False while another screen is showing; the editor's markers and buttons are then not in play. */
  enabled(): boolean;
  /** True while something covers the screen (the shortcut list): the mouse does nothing then. */
  blocked(): boolean;
  /** True while the piano covers the screen: the mouse plays its keys and does nothing else. */
  modal(): boolean;
  /** A press while the piano shows, at a point of the 640x360 screen. Returns true when it starts a note, so the drag that follows can slide to others. */
  pressModal(x: number, y: number): boolean;
  /** The pointer moved to a point while a note of the piano is held. */
  dragModal(x: number, y: number): void;
  /** The button was let go after a note of the piano. */
  releaseModal(): void;
  /** The cursor shape for a point while the piano shows. */
  cursorModal(x: number, y: number): string;
  /** A press while the editor is not showing, at a point of the 640x360 screen. Returns true when it starts a drag. */
  pressOther(x: number, y: number): boolean;
  /** The pointer moved to a point while a drag that `pressOther` started is on. */
  dragOther(x: number, y: number): void;
  /** The button was let go (or the drag was cancelled) after a drag that `pressOther` started. */
  releaseOther(): void;
  /** The cursor shape for a point while the editor is not showing. */
  cursorOther(x: number, y: number): string;
  /** A double click while the editor is not showing. */
  doubleClickOther(x: number, y: number): void;
  /** What is on screen right now, for working out what the pointer is over. */
  view(): EditorView;
  selectTab(index: number): void;
  toggleLoop(): void;
  togglePlay(): void;
  /** Moves a position marker (tab 0..3 of PARAM_TABS) to a 0..1 point in the file. */
  setPosition(tab: number, fraction: number): void;
  /** A handle of an envelope (0 attack peak, 1 end of decay, 2 end of release) was grabbed or dragged to a screen point.
      `filter` says it belongs to the filter's envelope, not the volume's; `top` that it is on the editor of the ENV tab, not on
      the curve over the overview. `grab` is where the pointer went down, given with the first call only: the handle then keeps
      the distance it had from the pointer, so grabbing it a few pixels off its centre does not make it jump. */
  setEnvelope(handle: number, x: number, y: number, filter: boolean, top: boolean, grab?: { x: number; y: number }): void;
  /** A button of the ENV tab was clicked: edit the filter's envelope (true) or the volume's (false). */
  setEnvTarget(filter: boolean): void;
  /** The circle of the filter plot was grabbed or dragged to a screen point: that is the cutoff and the resonance. */
  setCutoff(x: number, y: number): void;
  /** A type button of the filter was clicked: 0 off, 1 low pass, 2 high pass, 3 band pass. */
  setFilterType(type: number): void;
  /** A button of the LFO tab was clicked: the engine's name for the value, and the value. */
  setLfo(name: string, value: number): void;
  /** The LFO's wave was grabbed (`begin`) or dragged: up and down sets the amount, sideways slides the phase. */
  dragLfoWave(x: number, y: number, begin: boolean): void;
  /** The LFO's rate slider was grabbed or dragged to a screen x. */
  setLfoRate(x: number): void;
  /** A button of the SL tab was clicked. */
  sliceButton(id: SliceButtonId): void;
  /** The waveform of the SL tab was pressed at a screen x: on the point `index`, or (null) on empty waveform, where a point is added.
      Returns the slice to drag, or null when there is none (no sample). */
  pressSlice(index: number | null, x: number): number | null;
  /** The slice being dragged goes to a screen x. */
  dragSlice(index: number, x: number): void;
  /** A double click on a slice point: remove it. */
  deleteSlice(index: number): void;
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
  // `pending` is set when two handles share a spot: the first movement of a few pixels decides which one was meant
  // (mostly sideways moves the first, mostly up or down the second).
  let draggingOther = false;
  let draggingModal = false;
  let draggingSlice: { index: number; lastX: number } | null = null;
  let draggingCutoff: { lastX: number; lastY: number } | null = null;
  let draggingLfo: { what: "wave" | "rate"; lastX: number; lastY: number } | null = null;
  let draggingHandle: { handle: number; filter: boolean; top: boolean; press: { x: number; y: number }; first: boolean; lastX: number; lastY: number; pending?: { other: number; fromX: number; fromY: number } } | null = null;

  const drag = (x: number) => {
    if (!dragging) return;
    const fraction = Math.round(xToFraction(Math.round(x)) * 10_000) / 10_000;
    if (fraction === dragging.lastSent) return;
    dragging.lastSent = fraction;
    controls.setPosition(dragging.tab, fraction);
  };

  const dragHandle = (x: number, y: number) => {
    if (!draggingHandle) return;
    const pending = draggingHandle.pending;
    if (pending) {
      const dx = x - pending.fromX;
      const dy = y - pending.fromY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) return;
      const vertical = Math.abs(dy) > Math.abs(dx);
      // On the volume envelope the lower handle is the attack peak, which only moves sideways: a vertical move means the
      // other one. On the filter's curve the peak also sets the amount, so it is the other way round: up or down is the peak
      // (the amount), sideways is the end of the decay.
      const higher = vertical !== draggingHandle.filter;
      draggingHandle.handle = higher ? Math.max(draggingHandle.handle, pending.other) : Math.min(draggingHandle.handle, pending.other);
      draggingHandle.pending = undefined;
    }
    const px = Math.round(x);
    const py = Math.round(y);
    if (px === draggingHandle.lastX && py === draggingHandle.lastY) return; // one command per pixel moved
    draggingHandle.lastX = px;
    draggingHandle.lastY = py;
    const grab = draggingHandle.first ? draggingHandle.press : undefined;
    draggingHandle.first = false;
    controls.setEnvelope(draggingHandle.handle, px, py, draggingHandle.filter, draggingHandle.top, grab);
  };

  const dragCutoff = (x: number, y: number) => {
    if (!draggingCutoff) return;
    const px = Math.round(x);
    const py = Math.round(y);
    if (px === draggingCutoff.lastX && py === draggingCutoff.lastY) return; // one command per pixel moved
    draggingCutoff.lastX = px;
    draggingCutoff.lastY = py;
    controls.setCutoff(px, py);
  };

  const dragLfo = (x: number, y: number, begin = false) => {
    if (!draggingLfo) return;
    const px = Math.round(x);
    const py = Math.round(y);
    if (!begin && px === draggingLfo.lastX && py === draggingLfo.lastY) return; // one command per pixel moved
    draggingLfo.lastX = px;
    draggingLfo.lastY = py;
    if (draggingLfo.what === "wave") controls.dragLfoWave(px, py, begin);
    else controls.setLfoRate(px);
  };

  const down = (event: PointerEvent) => {
    if (event.button !== 0 || controls.blocked()) return;
    const { x, y } = toScreen(event);
    if (controls.modal()) {
      draggingModal = controls.pressModal(x, y);
      if (draggingModal) canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (!controls.enabled()) {
      draggingOther = controls.pressOther(x, y);
      if (draggingOther) canvas.setPointerCapture(event.pointerId);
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
      case "cutoff":
        draggingCutoff = { lastX: Number.NaN, lastY: Number.NaN };
        canvas.setPointerCapture(event.pointerId);
        dragCutoff(x, y);
        break;
      case "filterType":
        controls.setFilterType(hit.type);
        break;
      case "envTarget":
        controls.setEnvTarget(hit.filter);
        break;
      case "sliceButton":
        controls.sliceButton(hit.id);
        break;
      case "slicePoint":
      case "sliceAdd": {
        const index = controls.pressSlice(hit.kind === "slicePoint" ? hit.index : null, x);
        if (index !== null) {
          draggingSlice = { index, lastX: Math.round(x) };
          canvas.setPointerCapture(event.pointerId);
        }
        break;
      }
      case "lfoButton":
        controls.setLfo(hit.name, hit.value);
        break;
      case "lfoWave":
      case "lfoRate":
        draggingLfo = { what: hit.kind === "lfoWave" ? "wave" : "rate", lastX: Number.NaN, lastY: Number.NaN };
        canvas.setPointerCapture(event.pointerId);
        dragLfo(x, y, true);
        break;
      case "envelope":
        draggingHandle = { handle: hit.handle, filter: hit.filter === true, top: hit.top === true, press: { x, y }, first: true, lastX: Number.NaN, lastY: Number.NaN };
        if (hit.other !== undefined) draggingHandle.pending = { other: hit.other, fromX: x, fromY: y };
        canvas.setPointerCapture(event.pointerId);
        if (!draggingHandle.pending) dragHandle(x, y);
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
    if (controls.modal()) {
      const { x, y } = toScreen(event);
      if (draggingModal) controls.dragModal(x, y);
      else canvas.style.cursor = controls.cursorModal(x, y);
      return;
    }
    if (!controls.enabled()) {
      const { x, y } = toScreen(event);
      if (draggingOther) controls.dragOther(x, y);
      else canvas.style.cursor = controls.cursorOther(x, y);
      return;
    }
    const { x, y } = toScreen(event);
    if (dragging) {
      drag(x);
      return;
    }
    if (draggingSlice) {
      const px = Math.round(x);
      if (px !== draggingSlice.lastX) {
        draggingSlice.lastX = px; // one command per pixel moved
        controls.dragSlice(draggingSlice.index, px);
      }
      return;
    }
    if (draggingHandle) {
      dragHandle(x, y);
      return;
    }
    if (draggingCutoff) {
      dragCutoff(x, y);
      return;
    }
    if (draggingLfo) {
      dragLfo(x, y);
      return;
    }
    const hit = hitTest(controls.view(), x, y);
    canvas.style.cursor = hit?.kind === "marker" || hit?.kind === "slicePoint" ? "ew-resize" : hit?.kind === "sliceAdd" ? "crosshair" : hit?.kind === "envelope" || hit?.kind === "cutoff" || hit?.kind === "lfoWave" ? "move" : hit?.kind === "lfoRate" ? "ew-resize" : hit ? "pointer" : "default";
  };

  const end = () => {
    dragging = null;
    draggingHandle = null;
    draggingSlice = null;
    draggingCutoff = null;
    draggingLfo = null;
    if (draggingOther) controls.releaseOther();
    draggingOther = false;
    if (draggingModal) controls.releaseModal();
    draggingModal = false;
  };

  const doubleClick = (event: MouseEvent) => {
    if (event.button !== 0 || controls.blocked() || controls.modal()) return;
    const box = canvas.getBoundingClientRect();
    if (controls.enabled()) {
      // On the SL tab, a double click on a point removes it.
      const hit = hitTest(controls.view(), ((event.clientX - box.left) * SCREEN_W) / box.width, ((event.clientY - box.top) * SCREEN_H) / box.height);
      if (hit?.kind === "slicePoint") controls.deleteSlice(hit.index);
      return;
    }
    controls.doubleClickOther(((event.clientX - box.left) * SCREEN_W) / box.width, ((event.clientY - box.top) * SCREEN_H) / box.height);
  };

  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("dblclick", doubleClick);
  return () => {
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", end);
    canvas.removeEventListener("pointercancel", end);
    canvas.removeEventListener("dblclick", doubleClick);
  };
}
