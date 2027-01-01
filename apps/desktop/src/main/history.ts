import type { Clip, Pattern, PlayOrder } from "../shared/sample";

/** The part of the song that undo brings back: what is composed. Knobs, faders and samples are not in it. */
export interface SongState {
  tempo: number;
  tracks: TrackState[];
}

export interface TrackState {
  pattern: Pattern;
  /** Indexed by slot; null where there is no clip. */
  clips: (Clip | null)[];
  order: PlayOrder;
  slice: boolean;
  slices: number[];
}

export function sameState(a: SongState, b: SongState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The engine commands that turn the song `from` into the song `to`. Only what differs is touched, so what plays on keeps playing. */
export function commandsBetween(from: SongState, to: SongState): string[] {
  const commands: string[] = [];
  if (from.tempo !== to.tempo) commands.push(`tempo ${to.tempo}`);

  for (const [index, next] of to.tracks.entries()) {
    const prev = from.tracks[index]!;
    const prefix = `track ${index}`;

    if (JSON.stringify(prev.pattern) !== JSON.stringify(next.pattern)) {
      // All 16 steps are written while the pattern is still long enough to hold them, then it is cut to its length.
      commands.push(`${prefix} length 16`, `${prefix} clear`);
      for (const [step, entry] of next.pattern.entries()) {
        if (entry) commands.push(`${prefix} step ${step} ${entry.note} ${entry.velocity}${entry.tie ? " tie" : ""}`);
      }
      commands.push(`${prefix} length ${next.pattern.length}`);
    }

    const slots = Math.max(prev.clips.length, next.clips.length);
    for (let slot = 0; slot < slots; slot++) {
      const before = prev.clips[slot] ?? null;
      const after = next.clips[slot] ?? null;
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      if (before) commands.push(`${prefix} clip ${slot} delete`);
      if (!after) continue;
      commands.push(`${prefix} clip ${slot} new ${after.start} ${after.bars}`);
      for (const [step, entry] of after.pattern.entries()) {
        if (entry) commands.push(`${prefix} clip ${slot} step ${step} ${entry.note} ${entry.velocity}${entry.tie ? " tie" : ""}`);
      }
      commands.push(`${prefix} clip ${slot} length ${after.pattern.length}`);
    }

    if (prev.order !== next.order) commands.push(`${prefix} order ${next.order}`);

    if (JSON.stringify(prev.slices) !== JSON.stringify(next.slices) || prev.slice !== next.slice) {
      commands.push(`${prefix} slices set ${next.slices.map((point) => point.toFixed(4)).join(" ")}`.trimEnd(), `${prefix} set slice ${next.slice ? 1 : 0}`);
    }
  }
  return commands;
}

/** The states the song has been in, oldest first, with the one it is in now. */
export class History {
  private states: SongState[] = [];
  private index = -1;

  constructor(private readonly limit = 100) {}

  /** True until the first state is kept: that one is what the song was before anything was done. */
  get empty(): boolean {
    return this.states.length === 0;
  }

  /** Forgets everything, for a project that was opened or started. */
  reset(): void {
    this.states = [];
    this.index = -1;
  }

  /** Keeps `state` as the newest one, unless the song is still as it was. Whatever could be redone is lost. */
  commit(state: SongState): void {
    if (this.index >= 0 && sameState(this.states[this.index]!, state)) return;
    this.states.length = this.index + 1;
    this.states.push(state);
    if (this.states.length > this.limit + 1) this.states.shift();
    this.index = this.states.length - 1;
  }

  /** Steps back: the state the song was in and the one it goes to, or null at the start. */
  undo(): { from: SongState; to: SongState } | null {
    if (this.index < 1) return null;
    this.index--;
    return { from: this.states[this.index + 1]!, to: this.states[this.index]! };
  }

  redo(): { from: SongState; to: SongState } | null {
    if (this.index < 0 || this.index >= this.states.length - 1) return null;
    this.index++;
    return { from: this.states[this.index - 1]!, to: this.states[this.index]! };
  }
}
