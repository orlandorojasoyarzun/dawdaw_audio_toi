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
