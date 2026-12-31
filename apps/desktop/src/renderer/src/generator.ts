/** The settings of the random pattern generator. They belong to the app, not to a track: the same
    settings are used for whichever track is selected when R is pressed. (STEPS and ORDER, the first entries of
    the menu, are the exception: the length of the selected track's pattern and the order it plays in, so the window reads
    and changes them on the track and they are not stored here.) */
export interface GeneratorSettings {
  /** Chance, in percent, that each step is switched on. */
  density: number;
  /** Index into SCALES. */
  scale: number;
  /** The key, as a pitch class: 0 is C, 11 is B. */
  root: number;
  /** The lowest and highest note it may pick, as MIDI note numbers. */
  low: number;
  high: number;
}

/** `name` is what the engine's "random" command knows the scale by; `label` is what the screen shows. */
export const SCALES = [
  { name: "chromatic", label: "CHROM" },
  { name: "major", label: "MAJOR" },
  { name: "minor", label: "MINOR" },
  { name: "pentatonic", label: "PENT" },
  { name: "blues", label: "BLUES" },
] as const;

/** The order here is the order on screen, and the order N walks through. */
export const GENERATOR_FIELDS = ["steps", "order", "density", "scale", "root", "low", "high"] as const;
export type GeneratorField = (typeof GENERATOR_FIELDS)[number];

// Middle C is note 60 and plays a sample at its own pitch: the default range is an octave either side.
export const DEFAULT_GENERATOR: GeneratorSettings = { density: 50, scale: 3, root: 0, low: 48, high: 72 };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The settings after nudging one field. Shift takes a bigger step: 25 % of density, a whole octave of range. */
export function nudge(settings: GeneratorSettings, field: GeneratorField, direction: 1 | -1, coarse: boolean): GeneratorSettings {
  switch (field) {
    case "steps":
    case "order":
      return settings; // the track's, see nudgeSteps and the engine's "order"
    case "density":
      return { ...settings, density: clamp(settings.density + direction * (coarse ? 25 : 5), 0, 100) };
    case "scale":
      return { ...settings, scale: (settings.scale + direction + SCALES.length) % SCALES.length };
    case "root":
      return { ...settings, root: (settings.root + direction + 12) % 12 };
    case "low": {
      const low = clamp(settings.low + direction * (coarse ? 12 : 1), 0, 127);
      return { ...settings, low, high: Math.max(settings.high, low) }; // the range never turns upside down
    }
    case "high": {
      const high = clamp(settings.high + direction * (coarse ? 12 : 1), 0, 127);
      return { ...settings, high, low: Math.min(settings.low, high) };
    }
  }
}

/** The engine command that fills a pattern with random notes. `target` is "track 2", or "track 2 clip 5" for a clip. */
export function randomCommand(target: string, s: GeneratorSettings): string {
  return `${target} random ${s.density} ${SCALES[s.scale]!.name} ${s.low} ${s.high} ${s.root}`;
}

/** The new length of a pattern after nudging STEPS. Shift jumps to the next multiple of 4 (4, 8, 12, 16). */
export function nudgeSteps(length: number, direction: 1 | -1, coarse: boolean, max: number): number {
  const next = coarse
    ? direction === 1
      ? (Math.floor(length / 4) + 1) * 4
      : (Math.ceil(length / 4) - 1) * 4
    : length + direction;
  return clamp(next, 1, max);
}
