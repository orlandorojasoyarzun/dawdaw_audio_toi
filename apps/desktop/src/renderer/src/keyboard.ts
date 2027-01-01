import { PIANO_KEYS } from "./screen/piano.ts";

type Engine = Window["dawdaw"]["engine"];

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
  nextGeneratorField(step?: number): void;
  /** The SL tab's keys: S the slicer on or off, G the next grid (1/4, 1/8, 1/16), T detects the hits, I the magnet, C clears every point. Do nothing elsewhere. */
  sliceKey(key: "toggle" | "grid" | "detect" | "snap" | "clear"): void;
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
  /** D on the Arrangement screen: the selected track plays its steps forward, backward or at random, in turn. */
  cycleOrder(): void;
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
  /** P: shows or hides the piano keyboard. */
  togglePiano(): void;
  /** True while the piano covers the screen: then only the piano keys, the octave and the transport work. */
  pianoOpen(): boolean;
  /** R in the piano: arms or disarms recording. */
  toggleRecord(): void;
  /** Tab in the piano: a take loops over its clip (false) or runs on into new clips (true). */
  toggleAdvance(): void;
  /** The note the lowest piano key plays: a C that moves by octaves. */
  pianoBase(): number;
  /** Up and down in the piano: moves the keyboard an octave. */
  shiftOctave(direction: 1 | -1): void;
  /** A note started (true) or stopped (false) from the computer keyboard, so the drawn piano can show it. */
  noteHeld(note: number, on: boolean): void;
  /** Cmd/Ctrl+E: shows or hides the export dialog. */
  toggleExport(): void;
  /** True while the export dialog covers the screen: then only its own keys work. */
  exportOpen(): boolean;
  /** A key of the export dialog: rows with up/down, values with left/right (`big` is Shift), Enter exports, Esc closes it (or cancels the export that runs). */
  exportKey(key: "up" | "down" | "left" | "right" | "enter" | "escape", big: boolean): void;
  /** Cmd/Ctrl+Z takes back the last edit to the song, +Shift+Z brings it back. */
  undo(way: "undo" | "redo"): void;
  /** Cmd/Ctrl+S, +Shift+S and +O. */
  project(action: "save" | "saveAs" | "open" | "new"): void;
}

/** Wires the keyboard to the engine and the editor. Returns a function that removes the listeners. */
export function installKeyboard(engine: Engine, editor: EditorControls): () => void {
  // Which note each physical key started, and on which track, so its release always stops the same
  // note even if the selected track changed while the key was down.
  const held = new Map<string, { note: number; track: number }>();

  const releaseAll = () => {
    for (const { note, track } of held.values()) {
      engine.send(`track ${track} noteOff ${note}`);
      editor.noteHeld(note, false);
    }
    held.clear();
  };

  const press = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey) {
      // Cmd on a Mac, Ctrl elsewhere: the project commands. Anything else is left to the system.
      if (event.altKey || event.repeat || editor.helpOpen()) return;
      if (event.code === "KeyE") {
        event.preventDefault();
        releaseAll();
        editor.toggleExport();
        return;
      }
      if (editor.exportOpen()) return; // the dialog is open: the project commands wait
      if (event.code === "KeyD") {
        event.preventDefault();
        editor.duplicateClip();
        return;
      }
      if (event.code === "KeyZ") {
        event.preventDefault();
        editor.undo(event.shiftKey ? "redo" : "undo");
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
    if (editor.exportOpen()) {
      // The export dialog covers the screen: it takes the arrows, Enter and Esc, and nothing else.
      const keys: Record<string, "up" | "down" | "left" | "right" | "enter" | "escape"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "enter", Escape: "escape" };
      const key = keys[event.code];
      if (key) {
        event.preventDefault();
        if (!event.repeat || key === "left" || key === "right") editor.exportKey(key, event.shiftKey);
      }
      return;
    }
    if (event.code === "KeyP" && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) editor.togglePiano();
      return;
    }
    if (editor.pianoOpen()) {
      // The piano covers the screen: it takes the piano keys, the octave, the transport and the tempo, and nothing else.
      if (event.code === "Escape") {
        event.preventDefault();
        if (!event.repeat) editor.togglePiano();
      } else if (event.code === "ArrowUp" || event.code === "ArrowDown") {
        event.preventDefault();
        if (!event.repeat) editor.shiftOctave(event.code === "ArrowUp" ? 1 : -1);
      } else if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) editor.togglePlay(event.shiftKey);
      } else if (event.code === "Tab") {
        event.preventDefault();
        if (!event.repeat) editor.toggleAdvance();
      } else if (event.code === "KeyR") {
        event.preventDefault();
        if (!event.repeat) editor.toggleRecord();
      } else if (!event.altKey && !event.repeat) {
        playKey(event);
      }
      return;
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

    if (event.code === "KeyN" || event.code === "KeyB") {
      editor.nextGeneratorField(event.code === "KeyN" ? 1 : -1);
      return;
    }

    // The SL tab's own keys (they do nothing on the other screens).
    if (event.code === "KeyS" || event.code === "KeyG" || event.code === "KeyT" || event.code === "KeyI" || event.code === "KeyC") {
      editor.sliceKey(event.code === "KeyS" ? "toggle" : event.code === "KeyG" ? "grid" : event.code === "KeyT" ? "detect" : event.code === "KeyC" ? "clear" : "snap");
      return;
    }

    if (event.code === "KeyD") {
      editor.cycleOrder();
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
    // The letters play notes only inside the piano box (above); out here they do nothing.
  };

  const playKey = (event: KeyboardEvent) => {
    const offset = PIANO_KEYS.get(event.code);
    if (offset === undefined || held.has(event.code)) return;

    const note = editor.pianoBase() + offset;
    const track = editor.track();
    held.set(event.code, { note, track });
    engine.send(`track ${track} noteOn ${note}`);
    editor.noteHeld(note, true);
  };

  const release = (event: KeyboardEvent) => {
    const key = held.get(event.code);
    if (key === undefined) return;

    held.delete(event.code);
    engine.send(`track ${key.track} noteOff ${key.note}`);
    editor.noteHeld(key.note, false);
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
