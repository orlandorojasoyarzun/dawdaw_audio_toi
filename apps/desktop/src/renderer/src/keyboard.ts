type Engine = Window["dawdaw"]["engine"];

// Computer keyboard as a piano, Ableton style: the home row is the white keys,
// the row above is the black keys. A is middle C.
const BASE_NOTE = 60;
const PIANO_KEYS = new Map<string, number>([
  ["KeyA", 0], // C
  ["KeyW", 1], // C#
  ["KeyS", 2], // D
  ["KeyE", 3], // D#
  ["KeyD", 4], // E
  ["KeyF", 5], // F
  ["KeyT", 6], // F#
  ["KeyG", 7], // G
  ["KeyY", 8], // G#
  ["KeyH", 9], // A
  ["KeyU", 10], // A#
  ["KeyJ", 11], // B
  ["KeyK", 12], // C
]);

/** What the keys that are not piano keys can ask of the screen. */
export interface EditorControls {
  /** The track that keys and files are aimed at, 0-based. */
  track(): number;
  /** Moves the selection along the parameter bar; wraps around at both ends. */
  selectTab(step: 1 | -1): void;
  /** Nudges the selected parameter; `coarse` is the Shift key. */
  adjust(direction: 1 | -1, coarse: boolean): void;
  /** Switches between the Sample and the Arrangement screens. */
  toggleView(): void;
  /** Space: starts or stops the whole transport. With `onlyTrack` (Shift+Space), just the selected track. */
  togglePlay(onlyTrack: boolean): void;
  /** Changes the tempo by `bpm` (negative to slow down). */
  changeTempo(bpm: number): void;
  toggleMetronome(): void;
}

/** Wires the keyboard to the engine and the editor. Returns a function that removes the listeners. */
export function installKeyboard(engine: Engine, editor: EditorControls): () => void {
  // Which note each physical key started, and on which track, so its release always stops the same
  // note even if the selected track changed while the key was down.
  const held = new Map<string, { note: number; track: number }>();

  const releaseAll = () => {
    for (const { note, track } of held.values()) engine.send(`track ${track} noteOff ${note}`);
    held.clear();
  };

  const press = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    switch (event.code) {
      // Up and down turn the knob. They repeat while held on purpose.
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        editor.adjust(event.code === "ArrowUp" ? 1 : -1, event.shiftKey);
        return;
      // Left and right walk along the button bar, one step per press.
      case "ArrowLeft":
      case "ArrowRight":
        event.preventDefault();
        if (!event.repeat) editor.selectTab(event.code === "ArrowLeft" ? -1 : 1);
        return;
      // Tab flips between the Sample and the Arrangement screens.
      case "Tab":
        event.preventDefault(); // Tab would otherwise try to move the browser focus
        if (!event.repeat) editor.toggleView();
        return;
      case "Space":
        event.preventDefault(); // would scroll the page
        if (!event.repeat) editor.togglePlay(event.shiftKey);
        return;
    }

    // Tempo: the key that is printed "-" or "+", whatever the keyboard layout. Shift moves by ten.
    // Repeats are allowed, so holding the key sweeps the tempo.
    if (event.key === "-" || event.key === "_" || event.key === "+" || event.key === "=" || event.key === "*") {
      event.preventDefault();
      const up = event.key === "+" || event.key === "=" || event.key === "*";
      editor.changeTempo((up ? 1 : -1) * (event.shiftKey ? 10 : 1));
      return;
    }

    if (event.repeat) return;

    if (event.code === "KeyM") {
      editor.toggleMetronome();
      return;
    }

    if (event.code === "KeyO") {
      // The file dialog swallows key-up events, so stop everything first.
      releaseAll();
      void engine.openSample(editor.track());
      return;
    }

    const offset = PIANO_KEYS.get(event.code);
    if (offset === undefined || held.has(event.code)) return;

    const note = BASE_NOTE + offset;
    const track = editor.track();
    held.set(event.code, { note, track });
    engine.send(`track ${track} noteOn ${note}`);
  };

  const release = (event: KeyboardEvent) => {
    const key = held.get(event.code);
    if (key === undefined) return;

    held.delete(event.code);
    engine.send(`track ${key.track} noteOff ${key.note}`);
  };

  addEventListener("keydown", press);
  addEventListener("keyup", release);
  addEventListener("blur", releaseAll);
  return () => {
    removeEventListener("keydown", press);
    removeEventListener("keyup", release);
    removeEventListener("blur", releaseAll);
  };
}
