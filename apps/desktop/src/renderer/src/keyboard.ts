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
  /** Moves the selection along the parameter bar; wraps around at both ends. `coarse` is the Shift key. */
  selectTab(step: 1 | -1, coarse: boolean): void;
  /** Nudges the selected parameter; `coarse` is the Shift key, `alt` the Alt key. */
  adjust(direction: 1 | -1, coarse: boolean, alt: boolean): void;
  /** Enter on the Arrangement screen: switches the selected step on or off. */
  toggleStep(): void;
  /** L on the Arrangement screen: makes the selected step play the whole sample (a tie), or back to a normal note. */
  toggleTie(): void;
  /** V on the Sample screen: the ENV tab edits the other envelope, the volume's or the filter's. */
  toggleEnvTarget(): void;
  /** R on the Arrangement screen: fills the pattern of the selected track with random notes. */
  randomize(): void;
  /** N: picks the next setting of the random generator. */
  nextGeneratorField(): void;
  /** , and .: changes the selected generator setting; Shift takes a bigger step. */
  changeGenerator(direction: 1 | -1, coarse: boolean): void;
  /** Backspace on the Arrangement screen: switches the whole pattern of the track off. */
  clearPattern(): void;
  /** X: mutes or un-mutes the selected track (in the Mixer, the selected channel). */
  toggleMute(): void;
  /** Z: puts the selected track in solo, or takes it out. */
  toggleSolo(): void;
  /** Esc in the Arrangement: from the steps back to the timeline of clips. */
  escape(): void;
  /** Cmd/Ctrl+D in the Arrangement: copies the clip under the cursor right after itself. */
  duplicateClip(): void;
  /** Switches to the next screen: Sample, Arrangement, Mixer. */
  toggleView(): void;
  /** Space: starts or stops the whole transport. With `onlyTrack` (Shift+Space), just the selected track. */
  togglePlay(onlyTrack: boolean): void;
  /** Changes the tempo by `bpm` (negative to slow down). */
  changeTempo(bpm: number): void;
  toggleMetronome(): void;
  /** ? or F1: shows or hides the list of shortcuts. */
  toggleHelp(): void;
  /** True while the list of shortcuts covers the screen: then only closing it works. */
  helpOpen(): boolean;
  /** Tab or the arrows while the list of shortcuts is open: shows its next page. */
  turnHelpPage(): void;
  /** Cmd/Ctrl+S, +Shift+S and +O. */
  project(action: "save" | "saveAs" | "open" | "new"): void;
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
    if (event.metaKey || event.ctrlKey) {
      // Cmd on a Mac, Ctrl elsewhere: the project commands. Anything else is left to the system.
      if (event.altKey || event.repeat || editor.helpOpen()) return;
      if (event.code === "KeyD") {
        event.preventDefault();
        editor.duplicateClip();
        return;
      }
      const action = event.code === "KeyS" ? (event.shiftKey ? "saveAs" : "save") : event.code === "KeyO" && !event.shiftKey ? "open" : event.code === "KeyN" && !event.shiftKey ? "new" : null;
      if (action === null) return;
      event.preventDefault();
      releaseAll(); // the file dialog swallows key-up events
      editor.project(action);
      return;
    }

    if (event.key === "?" || event.code === "F1" || (event.code === "Escape" && editor.helpOpen())) {
      event.preventDefault();
      if (!event.repeat) editor.toggleHelp();
      return;
    }
    if (editor.helpOpen()) {
      if (event.code === "Tab" || event.code === "ArrowRight" || event.code === "ArrowLeft") {
        event.preventDefault();
        if (!event.repeat) editor.turnHelpPage();
      }
      return; // the list covers the screen: nothing else may change what is behind it
    }
    if (event.code === "Escape") {
      event.preventDefault();
      if (!event.repeat) editor.escape();
      return;
    }

    switch (event.code) {
      // Up and down turn the knob. They repeat while held on purpose.
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        editor.adjust(event.code === "ArrowUp" ? 1 : -1, event.shiftKey, event.altKey);
        return;
      // Left and right walk along the button bar, one step per press.
      case "ArrowLeft":
      case "ArrowRight":
        event.preventDefault();
        if (!event.repeat) editor.selectTab(event.code === "ArrowLeft" ? -1 : 1, event.shiftKey);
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
      case "Enter":
        event.preventDefault();
        if (!event.repeat) editor.toggleStep();
        return;
      // , and . turn the selected setting of the random generator. They repeat while held.
      case "Comma":
      case "Period":
        event.preventDefault();
        editor.changeGenerator(event.code === "Period" ? 1 : -1, event.shiftKey);
        return;
      case "Backspace":
        event.preventDefault();
        if (!event.repeat) editor.clearPattern();
        return;
    }

    if (event.altKey) return; // Alt only means something together with the arrows

    // Tempo: the key that is printed "-" or "+", whatever the keyboard layout. Shift moves by ten.
    // Repeats are allowed, so holding the key sweeps the tempo.
    if (event.key === "-" || event.key === "_" || event.key === "+" || event.key === "=" || event.key === "*") {
      event.preventDefault();
      const up = event.key === "+" || event.key === "=" || event.key === "*";
      editor.changeTempo((up ? 1 : -1) * (event.shiftKey ? 10 : 1));
      return;
    }

    if (event.repeat) return;

    if (event.code === "KeyR") {
      editor.randomize();
      return;
    }

    if (event.code === "KeyV") {
      editor.toggleEnvTarget();
      return;
    }

    if (event.code === "KeyL") {
      editor.toggleTie();
      return;
    }

    if (event.code === "KeyN") {
      editor.nextGeneratorField();
      return;
    }

    if (event.code === "KeyZ") {
      editor.toggleSolo();
      return;
    }

    if (event.code === "KeyX") {
      editor.toggleMute();
      return;
    }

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
