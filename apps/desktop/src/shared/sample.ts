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
  /** How many beats start..end lasts; 0 = off, the sample keeps its own speed. */
  beats: number;
  /** The volume envelope of every note: times in seconds, sustain a level from 0 to 1. */
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** The filter of every note: 0 off, 1 low pass, 2 high pass, 3 band pass; the cutoff in Hz; the resonance 0..1. */
  filter: number;
  cutoff: number;
  resonance: number;
  /** The filter's own envelope: how many octaves it moves the cutoff at its full level (negative closes it), then its ADSR. */
  filterAmount: number;
  filterAttack: number;
  filterDecay: number;
  filterSustain: number;
  filterRelease: number;
  /** The LFO: what it moves (0 off, 1 cutoff, 2 pitch, 3 volume), its shape (0 sine, 1 triangle, 2 square, 3 saw up, 4 saw down,
      5 sample and hold) and how far (0..1). The rate is in Hz, or, with `lfoSync`, a division of the tempo (0..7: 1/16, 1/8,
      1/4, 1/2 note, 1, 2, 4, 8 bars). `lfoPhase` 0..1 is where in its cycle each note starts the wave. */
  lfoDest: number;
  lfoShape: number;
  lfoAmount: number;
  lfoSync: boolean;
  lfoRate: number;
  lfoDivision: number;
  lfoPhase: number;
  /** The slicer: with it on, a note picks a slice (C4 the first, C#4 the second...) instead of a pitch. `slices` are where each
      one begins, fractions of the file in ascending order, at most MAX_SLICES. */
  slice: boolean;
  slices: number[];
}

/** How many slice points a track can have. */
export const MAX_SLICES = 32;

/** The engine's clock, as it reports it. Bars and beats count from 1, in 4/4. */
export interface Transport {
  playing: boolean;
  bpm: number;
  bar: number;
  beat: number;
  metronome: boolean;
  /** Sixteenths since play. A track with a pattern of length L is on step (step % L). */
  step: number;
}

/** The order a track plays the steps of its patterns in: front to back, back to front, or a shuffle that plays each step once per lap. */
export type PlayOrder = "forward" | "backward" | "random";
export const PLAY_ORDERS: readonly PlayOrder[] = ["forward", "backward", "random"];

/** A channel strip: the fader and the mute switch of one track. */
export interface Channel {
  /** -60 and below is silence, 6 is the most; 0 leaves the track as it is. */
  volumeDb: number;
  muted: boolean;
  /** While any track is in solo, only the tracks in solo are heard. */
  solo: boolean;
}

export const MIN_VOLUME_DB = -60;
export const MAX_VOLUME_DB = 6;

export const MIN_BPM = 20;
export const MAX_BPM = 300;

/** One step of a pattern that is switched on. */
export interface PatternStep {
  note: number;
  velocity: number;
  /** Plays the whole sample: it is not cut after its step, only when a later step starts a note. */
  tie?: boolean;
}

/** What a track plays by itself: up to PATTERN_STEPS sixteenth notes (as many as its length), null for a step that is off. */
export const PATTERN_STEPS = 16;
export type Pattern = (PatternStep | null)[];

/** A track can hold this many clips, in a timeline this many bars long. */
export const MAX_CLIPS = 32;
export const MAX_BARS = 64;

/** A pattern placed on a track's timeline. A track with clips plays only its clips. */
export interface Clip {
  /** Which of the track's MAX_CLIPS places it occupies; commands name a clip by it. */
  slot: number;
  /** The first bar, counting from 0. */
  start: number;
  /** How many bars it lasts; the pattern repeats inside. */
  bars: number;
  pattern: Pattern;
}

/** What the export dialog asks for. `quality` is the bit depth of a wav or flac, or the kbps of an mp3; the file name comes from a save dialog in the main process. */
export interface ExportOptions {
  format: "wav" | "flac" | "mp3";
  quality: number;
  sampleRate: number;
  /** Counting from 1, both included. */
  firstBar: number;
  lastBar: number;
  tailSeconds: number;
  /** The dB the highest peak of the file is brought to, or null to leave the level alone. */
  normalizeDb: number | null;
}

/** What the engine says about an export that runs. */
export type ExportEvent =
  | { state: "progress"; value: number }
  | { state: "done"; path: string }
  | { state: "error"; message: string }
  | { state: "cancelled" };
