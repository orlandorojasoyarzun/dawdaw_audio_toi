import type { LoadedSample, SamplerParams } from "../shared/sample";

export interface DawdawApi {
  platform: NodeJS.Platform;
  versions: { electron: string; chrome: string; node: string };
  engine: {
    /** Sends one text command to the audio engine, e.g. "noteOn 60", "noteOff 60" or "set tune 7". */
    send(command: string): void;
    /** Opens the file picker and loads the chosen audio file into the sampler. */
    openSample(): Promise<void>;
    /** Called each time the engine finishes loading a sample. Returns a function that unsubscribes. */
    onSample(callback: (sample: LoadedSample) => void): () => void;
    /** Called with every knob value each time one changes, and after each load. */
    onParams(callback: (params: SamplerParams) => void): () => void;
    /** Called about 50 times a second while notes sound, with each note's position (0..1) in the sample. */
    onPlayhead(callback: (positions: number[]) => void): () => void;
  };
}

declare global {
  interface Window {
    dawdaw: DawdawApi;
  }
}
