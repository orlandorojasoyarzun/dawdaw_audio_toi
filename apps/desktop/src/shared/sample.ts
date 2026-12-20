/** How many tracks the engine has. Tracks are numbered from 0. */
export const TRACK_COUNT = 8;

/** A sample the engine has loaded, as the UI sees it. */
export interface LoadedSample {
  name: string;
  seconds: number;
  sampleRate: number;
  channels: number;
  /** Lowest and highest value of each slice of the waveform, -127..127. Same length. */
  peakMin: number[];
  peakMax: number[];
}

/** The sampler's knobs, as the engine reports them after every change. */
export interface SamplerParams {
  /** Positions are fractions of the file, 0..1. */
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  loop: boolean;
  /** Semitones. */
  tune: number;
  gainDb: number;
}
