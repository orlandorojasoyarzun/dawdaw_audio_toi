import { isAbsolute, relative, resolve, sep } from "node:path";

import { MAX_BARS, MAX_BPM, MAX_CLIPS, MAX_SLICES, MAX_VOLUME_DB, MIN_BPM, MIN_VOLUME_DB, PATTERN_STEPS, PLAY_ORDERS, TRACK_COUNT, type Clip, type Pattern, type PlayOrder, type SamplerParams } from "../shared/sample";

/** One track of a project, as it is kept in memory and as it is written to the file. */
export interface ProjectTrack {
  /** Absolute path of the sample, or null for an empty track. */
  sample: string | null;
  params: SamplerParams;
  volumeDb: number;
  muted: boolean;
  /** The order its steps play in. */
  order: PlayOrder;
  /** As many steps as the pattern is long. */
  pattern: Pattern;
  /** The clips, by ascending slot; their own `slot` is not saved: they are numbered again when the project opens. */
  clips: Clip[];
}

export interface Project {
  tempo: number;
  metronome: boolean;
  /** The master fader, in dB. */
  master: number;
  tracks: ProjectTrack[];
}

const FORMAT = "dawdaw-project";
const VERSION = 7; // 7 added the play order, 6 the slicer, 5 the LFO, 4 the filter, 3 the envelope, 2 the clips; older files simply lack them
export const PROJECT_EXTENSION = "dawdaw";

export const DEFAULT_PARAMS: SamplerParams = { start: 0, end: 1, loopStart: 0, loopEnd: 1, loop: false, tune: 0, gainDb: 0, beats: 0, attack: 0.002, decay: 0, sustain: 1, release: 0.08, filter: 0, cutoff: 1000, resonance: 0.2, filterAmount: 0, filterAttack: 0.002, filterDecay: 0.25, filterSustain: 0, filterRelease: 0.1, lfoDest: 0, lfoShape: 0, lfoAmount: 0.5, lfoSync: false, lfoRate: 1, lfoDivision: 2, lfoPhase: 0, slice: false, slices: [] };

/** A project with nothing in it: the state the app starts in. */
export function emptyProject(): Project {
  return {
    tempo: 120,
    metronome: false,
    master: 0,
    tracks: Array.from({ length: TRACK_COUNT }, () => ({ sample: null, params: DEFAULT_PARAMS, volumeDb: 0, muted: false, order: "forward", pattern: emptyPattern(PATTERN_STEPS), clips: [] })),
  };
}

/** The text of a project file. A sample inside the project's folder is written relative to it, so the folder can be moved. */
export function serialize(project: Project, folder: string): string {
  const file = {
    format: FORMAT,
    version: VERSION,
    tempo: project.tempo,
    metronome: project.metronome,
    master: project.master,
    tracks: project.tracks.map((track) => ({
      sample: track.sample === null ? null : portablePath(track.sample, folder),
      start: track.params.start,
      end: track.params.end,
      loopStart: track.params.loopStart,
      loopEnd: track.params.loopEnd,
      loop: track.params.loop,
      tune: track.params.tune,
      gain: track.params.gainDb,
      beats: track.params.beats,
      attack: track.params.attack,
      decay: track.params.decay,
      sustain: track.params.sustain,
      release: track.params.release,
      filter: track.params.filter,
      cutoff: track.params.cutoff,
      resonance: track.params.resonance,
      filterAmount: track.params.filterAmount,
      filterAttack: track.params.filterAttack,
      filterDecay: track.params.filterDecay,
      filterSustain: track.params.filterSustain,
      filterRelease: track.params.filterRelease,
      lfoDest: track.params.lfoDest,
      lfoShape: track.params.lfoShape,
      lfoAmount: track.params.lfoAmount,
      lfoSync: track.params.lfoSync,
      lfoRate: track.params.lfoRate,
      lfoDivision: track.params.lfoDivision,
      lfoPhase: track.params.lfoPhase,
      slice: track.params.slice,
      slices: track.params.slices,
      volume: track.volumeDb,
      muted: track.muted,
      order: track.order,
      length: track.pattern.length,
      steps: stepsOf(track.pattern),
      clips: track.clips.map((clip) => ({ start: clip.start, bars: clip.bars, length: clip.pattern.length, steps: stepsOf(clip.pattern) })),
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

function stepsOf(pattern: Pattern) {
  return pattern.map((step) => (step ? { note: step.note, velocity: step.velocity, ...(step.tie ? { tie: true } : {}) } : null));
}

function portablePath(path: string, folder: string): string {
  const inside = relative(folder, path);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return path;
  return inside.split(sep).join("/");
}

/** Reads a project file. Returns the project, or a short reason why the text is not one. */
export function parse(text: string, folder: string): Project | string {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return "NOT A DAWDAW PROJECT";
  }
  if (!isRecord(data) || data["format"] !== FORMAT) return "NOT A DAWDAW PROJECT";
  if (typeof data["version"] !== "number" || data["version"] > VERSION) return "PROJECT IS FROM A NEWER DAWDAW";

  const rawTracks = Array.isArray(data["tracks"]) ? (data["tracks"] as unknown[]) : [];
  const tracks: ProjectTrack[] = [];
  for (let i = 0; i < TRACK_COUNT; i++) {
    const raw = rawTracks[i];
    tracks.push(isRecord(raw) ? parseTrack(raw, folder) : { sample: null, params: DEFAULT_PARAMS, volumeDb: 0, muted: false, order: "forward", pattern: emptyPattern(PATTERN_STEPS), clips: [] });
  }

  return {
    tempo: number(data["tempo"], MIN_BPM, MAX_BPM, 120),
    metronome: data["metronome"] === true,
    master: number(data["master"], MIN_VOLUME_DB, MAX_VOLUME_DB, 0),
    tracks,
  };
}

function parseTrack(raw: Record<string, unknown>, folder: string): ProjectTrack {
  const sample = typeof raw["sample"] === "string" && raw["sample"] !== "" && !/[\r\n]/.test(raw["sample"]) ? resolve(folder, raw["sample"]) : null;

  // Start before end, loop start before loop end: the engine would clamp them anyway, but a file that
  // is edited by hand should not make it do something surprising.
  const start = number(raw["start"], 0, 1, 0);
  const end = Math.max(start, number(raw["end"], 0, 1, 1));
  const loopStart = number(raw["loopStart"], 0, 1, 0);
  const loopEnd = Math.max(loopStart, number(raw["loopEnd"], 0, 1, 1));

  const pattern = parsePattern(raw["length"], raw["steps"]);

  // Clips that leave the timeline or overlap an earlier one are dropped: the engine would refuse them anyway.
  const clips: Clip[] = [];
  for (const item of Array.isArray(raw["clips"]) ? (raw["clips"] as unknown[]) : []) {
    if (!isRecord(item) || clips.length >= MAX_CLIPS) continue;
    const start = Math.round(number(item["start"], 0, MAX_BARS - 1, 0));
    const bars = Math.round(number(item["bars"], 1, MAX_BARS - start, 1));
    if (clips.some((other) => start < other.start + other.bars && other.start < start + bars)) continue;
    clips.push({ slot: clips.length, start, bars, pattern: parsePattern(item["length"], item["steps"]) });
  }

  return {
    sample,
    params: {
      start,
      end,
      loopStart,
      loopEnd,
      loop: raw["loop"] === true,
      tune: number(raw["tune"], -48, 48, 0),
      gainDb: number(raw["gain"], -60, 12, 0),
      beats: number(raw["beats"], 0, 256, 0),
      attack: number(raw["attack"], 0.001, 5, DEFAULT_PARAMS.attack),
      decay: number(raw["decay"], 0, 5, DEFAULT_PARAMS.decay),
      sustain: number(raw["sustain"], 0, 1, DEFAULT_PARAMS.sustain),
      release: number(raw["release"], 0.005, 5, DEFAULT_PARAMS.release),
      filter: Math.round(number(raw["filter"], 0, 3, DEFAULT_PARAMS.filter)),
      cutoff: number(raw["cutoff"], 20, 20000, DEFAULT_PARAMS.cutoff),
      resonance: number(raw["resonance"], 0, 1, DEFAULT_PARAMS.resonance),
      filterAmount: number(raw["filterAmount"], -8, 8, DEFAULT_PARAMS.filterAmount),
      filterAttack: number(raw["filterAttack"], 0.001, 5, DEFAULT_PARAMS.filterAttack),
      filterDecay: number(raw["filterDecay"], 0, 5, DEFAULT_PARAMS.filterDecay),
      filterSustain: number(raw["filterSustain"], 0, 1, DEFAULT_PARAMS.filterSustain),
      filterRelease: number(raw["filterRelease"], 0.005, 5, DEFAULT_PARAMS.filterRelease),
      lfoDest: Math.round(number(raw["lfoDest"], 0, 3, DEFAULT_PARAMS.lfoDest)),
      lfoShape: Math.round(number(raw["lfoShape"], 0, 5, DEFAULT_PARAMS.lfoShape)),
      lfoAmount: number(raw["lfoAmount"], 0, 1, DEFAULT_PARAMS.lfoAmount),
      lfoSync: raw["lfoSync"] === true,
      lfoRate: number(raw["lfoRate"], 0.05, 20, DEFAULT_PARAMS.lfoRate),
      lfoDivision: Math.round(number(raw["lfoDivision"], 0, 7, DEFAULT_PARAMS.lfoDivision)),
      lfoPhase: number(raw["lfoPhase"], 0, 1, DEFAULT_PARAMS.lfoPhase),
      slice: raw["slice"] === true,
      slices: parseSlices(raw["slices"]),
    },
    volumeDb: number(raw["volume"], MIN_VOLUME_DB, MAX_VOLUME_DB, 0),
    muted: raw["muted"] === true,
    order: PLAY_ORDERS.find((name) => name === raw["order"]) ?? "forward",
    pattern,
    clips,
  };
}

/** The slice points of a file: numbers inside 0..1, in order, none repeated, at most MAX_SLICES. The engine would tidy them too. */
function parseSlices(raw: unknown): number[] {
  const points = (Array.isArray(raw) ? (raw as unknown[]) : []).filter((p): p is number => typeof p === "number" && Number.isFinite(p)).map((p) => Math.min(1, Math.max(0, p)));
  return [...new Set(points)].sort((a, b) => a - b).slice(0, MAX_SLICES);
}

function parsePattern(rawLength: unknown, rawSteps: unknown): Pattern {
  const steps = Array.isArray(rawSteps) ? (rawSteps as unknown[]) : [];
  return emptyPattern(Math.round(number(rawLength, 1, PATTERN_STEPS, PATTERN_STEPS))).map((_, i) => {
    const step = steps[i];
    if (!isRecord(step)) return null;
    const note = Math.round(number(step["note"], 0, 127, 60));
    const velocity = Math.round(number(step["velocity"], 1, 127, 100));
    return step["tie"] === true ? { note, velocity, tie: true } : { note, velocity };
  });
}

export function emptyPattern(length: number): Pattern {
  return Array.from({ length }, () => null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A number inside [low, high]; the fallback when the value is not a number. */
function number(value: unknown, low: number, high: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
}
