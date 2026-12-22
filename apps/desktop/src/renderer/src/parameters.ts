import type { SamplerParams } from "../../shared/sample.ts";

export type ParamKind = "position" | "semitones" | "decibels" | "switch" | "beats" | "envelope";

/** One button of the parameter bar: which engine parameter it drives and how far a key press moves it. */
export interface ParamTab {
  label: string;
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
  { label: "START", engineName: "start", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => p.start },
  { label: "LOOP-S", engineName: "loopStart", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => effectiveLoop(p).from },
  { label: "LOOP-E", engineName: "loopEnd", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => effectiveLoop(p).to },
  { label: "END", engineName: "end", kind: "position", fine: 0.001, coarse: 0.01, read: (p) => p.end },
  { label: "TUNE", engineName: "tune", kind: "semitones", fine: 0.1, coarse: 1, read: (p) => p.tune },
  { label: "GAIN", engineName: "gain", kind: "decibels", fine: 0.5, coarse: 3, read: (p) => p.gainDb },
  { label: "LOOP", engineName: "loop", kind: "switch", fine: 1, coarse: 1, read: (p) => (p.loop ? 1 : 0) },
  // Shift jumps by powers of two (see stepBeats), the usual lengths of a loop, so `coarse` is not used.
  { label: "BEATS", engineName: "beats", kind: "beats", fine: 1, coarse: 1, read: (p) => p.beats },
  // One button for the four envelope values: N picks which one UP/DN moves (see ENVELOPE_FIELDS).
  { label: "ENV", engineName: "", kind: "envelope", fine: 0, coarse: 0, read: () => 0 },
];

/** The index of the ENV button in PARAM_TABS. */
export const ENVELOPE_TAB = PARAM_TABS.findIndex((tab) => tab.kind === "envelope");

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
};

const DECIMALS: Record<ParamKind, number> = { position: 4, semitones: 2, decibels: 1, switch: 0, beats: 2, envelope: 3 };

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
  if (tab.kind === "envelope") return ""; // moved with stepEnvelope, which knows which value

  if (tab.kind === "beats" && coarse) return `set ${tab.engineName} ${stepBeats(tab.read(params), direction).toFixed(2)}`;

  const next = tab.read(params) + direction * (coarse ? tab.coarse : tab.fine);
  // Rounding hides float noise (0.1 + 0.2); "=== 0" turns a stray -0 into 0 so no "-0.00" is ever sent.
  const rounded = Math.round(next * 10_000) / 10_000;
  return `set ${tab.engineName} ${(rounded === 0 ? 0 : rounded).toFixed(DECIMALS[tab.kind])}`;
}
