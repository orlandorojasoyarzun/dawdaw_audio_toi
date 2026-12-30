import type { SamplerParams } from "../../shared/sample.ts";

export type ParamKind = "position" | "semitones" | "decibels" | "switch" | "beats" | "envelope" | "filter" | "lfo" | "slice";

/** One button of the parameter bar: which engine parameter it drives and how far a key press moves it. */
export interface ParamTab {
  /** What the button says: short, because the whole bar has to fit the screen. */
  label: string;
  /** The full name, for the readout under the bar; the label when there is none. */
  name?: string;
  /** The name the engine's "set" command knows it by. */
  engineName: string;
  kind: ParamKind;
  /** Step of the arrow key alone, and with Shift. Positions are fractions of the file. */
  fine: number;
  coarse: number;
  read(params: SamplerParams): number;
}

// Mirrors SampleParams::effectiveLoop in the engine: the loop points, cut down to fit between
// start and end. Showing and stepping from these (not the raw values) means the markers are
// always where the loop really starts and ends. Keep the two in step.
const MIN_REGION = 0.0005;

export function effectiveLoop(p: SamplerParams): { from: number; to: number } {
  const from = Math.max(p.loopStart, p.start);
  const to = Math.min(p.loopEnd, p.end);
  return to - from < MIN_REGION ? { from: p.start, to: p.end } : { from, to };
}

// The order here is the order on screen, and the order the selection walks through.
export const PARAM_TABS: readonly ParamTab[] = [
  { label: "ST", name: "START", engineName: "start", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => p.start },
  { label: "LS", name: "LOOP-S", engineName: "loopStart", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => effectiveLoop(p).from },
  { label: "LE", name: "LOOP-E", engineName: "loopEnd", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => effectiveLoop(p).to },
  { label: "EN", name: "END", engineName: "end", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => p.end },
  { label: "TUNE", engineName: "tune", kind: "semitones", fine: 0.1, coarse: 1, read: (p) => p.tune },
  { label: "GAIN", engineName: "gain", kind: "decibels", fine: 0.5, coarse: 3, read: (p) => p.gainDb },
  { label: "LOOP", engineName: "loop", kind: "switch", fine: 1, coarse: 1, read: (p) => (p.loop ? 1 : 0) },
  // Shift jumps by powers of two (see stepBeats), the usual lengths of a loop, so `coarse` is not used.
  { label: "BEATS", engineName: "beats", kind: "beats", fine: 1, coarse: 1, read: (p) => p.beats },
  // One button for the four envelope values: N picks which one UP/DN moves (see ENVELOPE_FIELDS).
  { label: "ENV", engineName: "", kind: "envelope", fine: 0, coarse: 0, read: () => 0 },
  // The same for the filter: eight values, picked with N (see FILTER_FIELDS).
  { label: "FLT", engineName: "", kind: "filter", fine: 0, coarse: 0, read: () => 0 },
  // And for the LFO: six values (see LFO_FIELDS).
  { label: "LFO", engineName: "", kind: "lfo", fine: 0, coarse: 0, read: () => 0 },
  // The slicer: its points, grid and detector are on one panel (see the SLICE_* in layout.ts).
  { label: "SL", name: "SLICER", engineName: "", kind: "slice", fine: 0.001, coarse: 0.01, read: () => 0 },
];

/** The index of the SL button in PARAM_TABS. */
export const SLICE_TAB = PARAM_TABS.findIndex((tab) => tab.kind === "slice");

/** The note of the first slice: the sample's root note, as in the engine (SampleSound::rootNote). */
export const SLICE_FIRST_NOTE = 60;

/** The divisions of the beat the grid buttons make: a quarter, an eighth and a sixteenth note. */
export const SLICE_GRIDS = [4, 8, 16] as const;

/** The points of a grid of quarters (4), eighths (8) or sixteenths (16) between start and end, as the engine's Slicer::gridPoints
    makes them: that part lasts `beats` beats, or, with BEATS off, as many as its length in seconds makes at `bpm`. The slicer's
    SNAP uses it to know where the magnet is. Keep the two in step. */
export function sliceGrid(params: SamplerParams, fileSeconds: number, bpm: number, division: number): number[] {
  const noteBeats = 4 / division;
  const totalBeats = params.beats > 0 ? params.beats : ((params.end - params.start) * fileSeconds * bpm) / 60;
  const points: number[] = [];
  for (let i = 0; i < 32; i++) {
    const at = i * noteBeats;
    if (at > totalBeats - 1e-6) break;
    points.push(params.start + ((params.end - params.start) * at) / totalBeats);
  }
  return points;
}

/** The index of the ENV button in PARAM_TABS. */
export const ENVELOPE_TAB = PARAM_TABS.findIndex((tab) => tab.kind === "envelope");

/** The index of the FLT button in PARAM_TABS. */
export const FILTER_TAB = PARAM_TABS.findIndex((tab) => tab.kind === "filter");

/** The index of the LFO button in PARAM_TABS. */
export const LFO_TAB = PARAM_TABS.findIndex((tab) => tab.kind === "lfo");

/** The four values of the volume envelope. Times move by a ratio (a millisecond and a few seconds both matter). */
export const ENVELOPE_FIELDS = [
  { label: "ATK", engineName: "attack", time: true, read: (p: SamplerParams) => p.attack },
  { label: "DEC", engineName: "decay", time: true, read: (p: SamplerParams) => p.decay },
  { label: "SUS", engineName: "sustain", time: false, read: (p: SamplerParams) => p.sustain },
  { label: "REL", engineName: "release", time: true, read: (p: SamplerParams) => p.release },
] as const;

/** The command that moves one envelope value a step. The engine clamps it to the valid range. */
export function stepEnvelope(field: number, params: SamplerParams, direction: 1 | -1, coarse: boolean): string {
  const f = ENVELOPE_FIELDS[field]!;
  const value = f.read(params);
  let next: number;
  if (!f.time) next = value + direction * (coarse ? 0.1 : 0.01);
  else if (direction === 1) next = Math.max(value * (coarse ? 1.5 : 1.1), value + 0.001);
  else next = Math.min(value / (coarse ? 1.5 : 1.1), value - 0.001);
  return `set ${f.engineName} ${Math.max(0, next).toFixed(3)}`;
}

/** Which of FILTER_FIELDS the ENV tab edits when it is on the filter's envelope: the amount, then attack, decay, sustain, release. */
export const ENV_FILTER_FIELDS = [3, 4, 5, 6, 7] as const;

export const FILTER_TYPES = ["OFF", "LP", "HP", "BP"] as const;

/** The eight values of the filter, in the order N walks through them: the filter itself, then its own envelope. `text` is
    what the readout shows; `point` is the corner of the filter curve the value moves (-1: none), see filterShape. */
export const FILTER_FIELDS = [
  { label: "TYPE", engineName: "filter", point: -1, text: (p: SamplerParams) => FILTER_TYPES[p.filter] ?? "OFF" },
  { label: "CUT", engineName: "cutoff", point: 4, text: (p: SamplerParams) => (p.cutoff >= 1000 ? `${(p.cutoff / 1000).toFixed(2)}KHZ` : `${Math.round(p.cutoff)}HZ`) },
  { label: "RES", engineName: "resonance", point: -1, text: (p: SamplerParams) => `${Math.round(p.resonance * 100)}%` },
  { label: "AMT", engineName: "filterAmount", point: 1, text: (p: SamplerParams) => `${p.filterAmount >= 0 ? "+" : ""}${p.filterAmount.toFixed(1)}OCT` },
  { label: "A", engineName: "filterAttack", point: 1, text: (p: SamplerParams) => p.filterAttack.toFixed(3) },
  { label: "D", engineName: "filterDecay", point: 2, text: (p: SamplerParams) => p.filterDecay.toFixed(3) },
  { label: "S", engineName: "filterSustain", point: 2, text: (p: SamplerParams) => `${Math.round(p.filterSustain * 100)}%` },
  { label: "R", engineName: "filterRelease", point: 4, text: (p: SamplerParams) => p.filterRelease.toFixed(3) },
] as const;

/** The command that moves one filter value a step; the engine clamps it. The type walks round the four; the cutoff moves
    by semitones (a whole octave with Shift), the amount by tenths of an octave; times by a ratio, as in the envelope. */
export function stepFilter(field: number, params: SamplerParams, direction: 1 | -1, coarse: boolean): string {
  const name = FILTER_FIELDS[field]!.engineName;
  const clean = (value: number, decimals: number) => (Math.round(value * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
  switch (name) {
    case "filter":
      return `set filter ${(params.filter + direction + 4) % 4}`;
    case "cutoff":
      return `set cutoff ${Math.min(20000, Math.max(20, params.cutoff * 2 ** (direction * (coarse ? 1 : 1 / 12)))).toFixed(1)}`;
    case "resonance":
      return `set resonance ${clean(Math.min(1, Math.max(0, params.resonance + direction * (coarse ? 0.1 : 0.01))), 3)}`;
    case "filterAmount":
      return `set filterAmount ${clean(Math.min(8, Math.max(-8, params.filterAmount + direction * (coarse ? 1 : 0.1))), 3)}`;
    case "filterSustain":
      return `set filterSustain ${clean(Math.min(1, Math.max(0, params.filterSustain + direction * (coarse ? 0.1 : 0.01))), 3)}`;
    default: {
      const value = name === "filterAttack" ? params.filterAttack : name === "filterDecay" ? params.filterDecay : params.filterRelease;
      const next = direction === 1 ? Math.max(value * (coarse ? 1.5 : 1.1), value + 0.001) : Math.min(value / (coarse ? 1.5 : 1.1), value - 0.001);
      return `set ${name} ${clean(Math.max(0, next), 3)}`;
    }
  }
}

export const LFO_DESTINATIONS = ["OFF", "CUT", "PITCH", "VOL"] as const;
export const LFO_SHAPES = ["SIN", "TRI", "SQR", "SAW+", "SAW-", "S&H"] as const;
/** The divisions of the tempo, by the length of a cycle: a sixteenth, an eighth, a quarter and a half note, then bars. */
export const LFO_DIVISIONS = ["1/16", "1/8", "1/4", "1/2", "1BAR", "2BAR", "4BAR", "8BAR"] as const;

/** How many beats one cycle lasts for each division: Lfo::divisionBeats in the engine. */
export const LFO_DIVISION_BEATS = [0.25, 0.5, 1, 2, 4, 8, 16, 32] as const;

// Mirrors Lfo.h in the engine: how far the amount (0..1) moves each destination. Change both together.
export const LFO_CUTOFF_OCTAVES = 4;
export const LFO_PITCH_SEMITONES = 12; // at full amount; the pitch follows the square of the amount
export const LFO_MIN_RATE = 0.05;
export const LFO_MAX_RATE = 20;

/** What the amount means for the destination it is aimed at, as text. */
export function lfoAmountText(p: SamplerParams): string {
  if (p.lfoDest === 1) return `${(LFO_CUTOFF_OCTAVES * p.lfoAmount).toFixed(1)}OCT`;
  if (p.lfoDest === 2) return `${(LFO_PITCH_SEMITONES * p.lfoAmount * p.lfoAmount).toFixed(2)}ST`;
  return `${Math.round(p.lfoAmount * 100)}%`;
}

/** The six values of the LFO, in the order N walks through them. */
export const LFO_FIELDS = [
  { label: "DEST", engineName: "lfoDest", text: (p: SamplerParams) => LFO_DESTINATIONS[p.lfoDest] ?? "OFF" },
  { label: "SHAPE", engineName: "lfoShape", text: (p: SamplerParams) => LFO_SHAPES[p.lfoShape] ?? "SIN" },
  { label: "AMT", engineName: "lfoAmount", text: lfoAmountText },
  { label: "SYNC", engineName: "lfoSync", text: (p: SamplerParams) => (p.lfoSync ? "ON" : "OFF") },
  { label: "RATE", engineName: "lfoRate", text: (p: SamplerParams) => (p.lfoSync ? (LFO_DIVISIONS[p.lfoDivision] ?? "1/4") : `${p.lfoRate.toFixed(2)}HZ`) },
  { label: "PHASE", engineName: "lfoPhase", text: (p: SamplerParams) => `${Math.round(p.lfoPhase * 360)}DEG` },
] as const;

/** The command that moves one LFO value a step; the engine clamps it. Destination and shape walk round their lists, the sync
    switch flips, the rate goes by a ratio in Hz or by one division when synced, the phase by 5 degrees (45 with Shift). */
export function stepLfo(field: number, params: SamplerParams, direction: 1 | -1, coarse: boolean): string {
  const name = LFO_FIELDS[field]!.engineName;
  const clean = (value: number, decimals: number) => (Math.round(value * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
  switch (name) {
    case "lfoDest":
      return `set lfoDest ${(params.lfoDest + direction + LFO_DESTINATIONS.length) % LFO_DESTINATIONS.length}`;
    case "lfoShape":
      return `set lfoShape ${(params.lfoShape + direction + LFO_SHAPES.length) % LFO_SHAPES.length}`;
    case "lfoSync":
      return `set lfoSync ${params.lfoSync ? 0 : 1}`;
    case "lfoAmount":
      return `set lfoAmount ${clean(Math.min(1, Math.max(0, params.lfoAmount + direction * (coarse ? 0.1 : 0.01))), 3)}`;
    case "lfoRate":
      if (params.lfoSync) return `set lfoDivision ${Math.min(LFO_DIVISIONS.length - 1, Math.max(0, params.lfoDivision + direction))}`;
      return `set lfoRate ${clean(Math.min(LFO_MAX_RATE, Math.max(LFO_MIN_RATE, params.lfoRate * (direction === 1 ? (coarse ? 1.5 : 1.1) : 1 / (coarse ? 1.5 : 1.1)))), 2)}`;
    default:
      return `set lfoPhase ${clean((((params.lfoPhase + (direction * (coarse ? 45 : 5)) / 360) % 1) + 1) % 1, 4)}`;
  }
}

export const DEFAULT_PARAMS: SamplerParams = {
  start: 0,
  end: 1,
  loopStart: 0,
  loopEnd: 1,
  loop: false,
  tune: 0,
  gainDb: 0,
  beats: 0,
  attack: 0.002,
  decay: 0,
  sustain: 1,
  release: 0.08,
  filter: 0,
  cutoff: 1000,
  resonance: 0.2,
  filterAmount: 0,
  filterAttack: 0.002,
  filterDecay: 0.25,
  filterSustain: 0,
  filterRelease: 0.1,
  lfoDest: 0,
  lfoShape: 0,
  lfoAmount: 0.5,
  lfoSync: false,
  lfoRate: 1,
  lfoDivision: 2,
  lfoPhase: 0,
  slice: false,
  slices: [],
};

const DECIMALS: Record<ParamKind, number> = { position: 4, semitones: 2, decibels: 1, switch: 0, beats: 2, envelope: 3, filter: 3, lfo: 3, slice: 0 };

/** Shift on the BEATS button: the next power of two above or below, so a loop goes 4, 8, 16, 32.
    Going down from 1 switches the feature off (0). */
export function stepBeats(beats: number, direction: 1 | -1): number {
  if (direction === 1) {
    let next = 1;
    while (next <= beats) next *= 2;
    return next;
  }
  let below = 0;
  for (let power = 1; power < beats; power *= 2) below = power;
  return below;
}

/** The command that moves `tab` one step from where it is now. The engine clamps it to the valid range. */
export function stepCommand(tab: ParamTab, params: SamplerParams, direction: 1 | -1, coarse: boolean): string {
  if (tab.kind === "switch") return `set ${tab.engineName} ${tab.read(params) ? 0 : 1}`;
  if (tab.kind === "envelope" || tab.kind === "filter" || tab.kind === "lfo" || tab.kind === "slice") return ""; // moved with stepEnvelope, stepFilter or stepLfo, which know which value

  if (tab.kind === "beats" && coarse) return `set ${tab.engineName} ${stepBeats(tab.read(params), direction).toFixed(2)}`;

  const next = tab.read(params) + direction * (coarse ? tab.coarse : tab.fine);
  // Rounding hides float noise (0.1 + 0.2); "=== 0" turns a stray -0 into 0 so no "-0.00" is ever sent.
  const rounded = Math.round(next * 10_000) / 10_000;
  return `set ${tab.engineName} ${(rounded === 0 ? 0 : rounded).toFixed(DECIMALS[tab.kind])}`;
}
