import type { SamplerParams } from "../../shared/sample.ts";

export type ParamKind = "position" | "semitones" | "decibels" | "switch" | "beats";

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
  { label: "BEATS", engineName: "beats", kind: "beats", fine: 1, coarse: 4, read: (p) => p.beats },
];

export const DEFAULT_PARAMS: SamplerParams = {
  start: 0,
  end: 1,
  loopStart: 0,
  loopEnd: 1,
  loop: false,
  tune: 0,
  gainDb: 0,
  beats: 0,
};

const DECIMALS: Record<ParamKind, number> = { position: 4, semitones: 2, decibels: 1, switch: 0, beats: 2 };

/** The command that moves `tab` one step from where it is now. The engine clamps it to the valid range. */
export function stepCommand(tab: ParamTab, params: SamplerParams, direction: 1 | -1, coarse: boolean): string {
  if (tab.kind === "switch") return `set ${tab.engineName} ${tab.read(params) ? 0 : 1}`;

  const next = tab.read(params) + direction * (coarse ? tab.coarse : tab.fine);
  // Rounding hides float noise (0.1 + 0.2); "=== 0" turns a stray -0 into 0 so no "-0.00" is ever sent.
  const rounded = Math.round(next * 10_000) / 10_000;
  return `set ${tab.engineName} ${(rounded === 0 ? 0 : rounded).toFixed(DECIMALS[tab.kind])}`;
}
