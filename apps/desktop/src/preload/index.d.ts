import type { LoadedSample, Pattern, SamplerParams, Transport } from "../shared/sample";

export interface DawdawApi {
  platform: NodeJS.Platform;
  versions: { electron: string; chrome: string; node: string };
  engine: {
    /** Sends one text command to the audio engine, e.g. "track 0 noteOn 60", "track 0 set tune 7", "tempo 128" or "transport play". */
    send(command: string): void;
    /** Opens the file picker and loads the chosen audio file into the given track (0-based). */
    openSample(track: number): Promise<void>;
    /** Called each time the engine finishes loading a sample into a track. Returns a function that unsubscribes. */
    onSample(callback: (track: number, sample: LoadedSample) => void): () => void;
    /** Called with a track's knob values each time one changes, and after each load. */
    onParams(callback: (track: number, params: SamplerParams) => void): () => void;
    /** Called about 50 times a second while notes sound, with each note's position (0..1) in the sample of a track. */
    onPlayhead(callback: (track: number, positions: number[]) => void): () => void;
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
