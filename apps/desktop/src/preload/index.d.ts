import type { Channel, Clip, ExportEvent, ExportOptions, LoadedSample, Pattern, PlayOrder, SamplerParams, Transport } from "../shared/sample";

export interface DawdawApi {
  platform: NodeJS.Platform;
  versions: { electron: string; chrome: string; node: string };
  engine: {
    /** Sends one text command to the audio engine, e.g. "track 0 noteOn 60", "track 0 set tune 7", "tempo 128" or "transport play". */
    send(command: string): void;
    /** Opens the file picker and loads the chosen audio file into the given track (0-based). */
    openSample(track: number): Promise<void>;
    /** Saves the project ("save" asks for a name only the first time), saves it under a new name, opens one, or starts an empty one (after asking). The dialogs open in the main process. */
    runProject(action: "save" | "saveAs" | "open" | "new"): Promise<void>;
    /** The formats the engine can write: "wav", "flac" and, when it has an encoder, "mp3". */
    exportFormats(): Promise<string[]>;
    /** Opens a save dialog (in the main process) and, if a file is picked, starts the export. Resolves to false when it was cancelled or refused. */
    runExport(options: ExportOptions): Promise<boolean>;
    /** Takes back the last edit to the steps, clips, slices, play order or tempo; false when there is nothing to take back. */
    undo(): Promise<boolean>;
    /** Brings back what undo took away; false when there is nothing to bring back. */
    redo(): Promise<boolean>;
    /** Stops the export that runs; "cancelled" arrives through onExport. */
    cancelExport(): void;
    /** Called with the progress of an export, and then with how it ended. */
    onExport(callback: (event: ExportEvent) => void): () => void;
    /** Called when a clip is made or changed, with the clip, or deleted, with null. */
    onClip(callback: (track: number, slot: number, clip: Clip | null) => void): () => void;
    /** Called when the step a track is playing changes: the clip's slot (-1 for the track's own pattern) and the step, or null when it plays none. */
    onStepNow(callback: (track: number, now: { slot: number; step: number } | null) => void): () => void;
    /** Called with the order a track plays its steps in, after every change to it. */
    onOrder(callback: (track: number, order: PlayOrder) => void): () => void;
    /** Called with a track's volume and mute switch after every change to them. */
    onChannel(callback: (track: number, channel: Channel) => void): () => void;
    /** Called with how loud each track is playing, then the master (whole dB, -60 = silence), while it changes. */
    onLevels(callback: (levels: number[]) => void): () => void;
    /** Called with the master volume (dB) after every change to it. */
    onMaster(callback: (volumeDb: number) => void): () => void;
    /** Called when a track is emptied (opening a project does that to tracks without a sample). */
    onUnloaded(callback: (track: number) => void): () => void;
    /** Called with a short message to show in the status bar for a moment, e.g. "SAVED SONG.DAWDAW". */
    onNotice(callback: (text: string) => void): () => void;
    /** Called each time the engine finishes loading a sample into a track. Returns a function that unsubscribes. */
    onSample(callback: (track: number, sample: LoadedSample) => void): () => void;
    /** Called with a track's knob values each time one changes, and after each load. */
    onParams(callback: (track: number, params: SamplerParams) => void): () => void;
    /** Called about 50 times a second while notes sound, with each note's position (0..1) in the sample of a track. */
    onPlayhead(callback: (track: number, positions: number[]) => void): () => void;
    /** Called about 50 times a second while a note with the filter on sounds, with the filter's cutoff in Hz for each such note of a track. */
    onLiveCutoff(callback: (track: number, cutoffs: number[]) => void): () => void;
    /** Called with a track's pattern (16 steps, null = off) after every change to it. */
    onPattern(callback: (track: number, pattern: Pattern) => void): () => void;
    /** Called with the clock (tempo, bar, beat, running) after every change and at every beat while it runs. */
    onTransport(callback: (transport: Transport) => void): () => void;
  };
}

declare global {
  interface Window {
    dawdaw: DawdawApi;
  }
}
