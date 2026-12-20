import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { PATTERN_STEPS, TRACK_COUNT, type LoadedSample, type Pattern, type SamplerParams, type Transport } from "../shared/sample";

// The only commands the renderer is allowed to forward to the engine.
// "load" is deliberately missing: only the main process may tell the engine which file to read.
// "set" takes a plain decimal number; the engine clamps it to the parameter's range.
// "tempo" takes 20 to 300 with at most one decimal; the engine clamps it anyway.
// Everything about one track starts with "track <0-7>"; a bare "noteOff" releases every track.
const ALLOWED_COMMAND =
  /^(track [0-7] (noteOn \d{1,3}( \d{1,3})?|noteOff( \d{1,3})?|set (start|end|loopStart|loopEnd|tune|gain|beats) -?\d{1,3}(\.\d{1,4})?|set loop [01]|step (\d|1[0-5]) (off|\d{1,3}( \d{1,3})?)|clear|length ([1-9]|1[0-6])|random \d{1,3} (chromatic|major|minor|pentatonic|blues) \d{1,3} \d{1,3} \d{1,2})|noteOff|buffer \d{2,4}|tempo \d{2,3}(\.\d)?|transport (play|stop)|metronome (on|off))$/;

/** What the engine reports on its own, without being asked. */
export interface EngineHandlers {
  onSample(track: number, sample: LoadedSample): void;
  /** The knob values of a track, after every change and after every load. */
  onParams(track: number, params: SamplerParams): void;
  /** Where each sounding note of a track is in its sample, 0..1. Empty when the track is silent. */
  onPlayhead(track: number, positions: number[]): void;
  /** The clock: after every change, and at every beat while it runs. */
  onTransport(transport: Transport): void;
  /** A track's pattern, after every change to it. */
  onPattern(track: number, pattern: Pattern): void;
}

/** Runs the C++ audio engine as a child process and talks to it in text lines over stdio. */
export class EngineProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private readonly binaryPath: string;
  private readonly handlers: EngineHandlers;
  // The "sample" line arrives first; it waits here for the "peaks" line that completes it.
  private pendingInfo: { track: number; info: Omit<LoadedSample, "peakMin" | "peakMax"> } | null = null;

  constructor(binaryPath: string, handlers: EngineHandlers) {
    this.binaryPath = binaryPath;
    this.handlers = handlers;
  }

  start(): void {
    const child = spawn(this.binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;

    createInterface({ input: child.stdout }).on("line", (line) => {
      // Playhead lines arrive about 50 times a second and transport lines at every beat; keep them out of the log.
      if (!line.startsWith("playhead ") && !line.startsWith("transport ")) {
        console.log(`[engine] ${line.length > 120 ? `${line.slice(0, 120)}…` : line}`);
      }
      if (this.handleEvent(line)) return;
      if (line !== "ready") return;

      this.ready = true;
      // The engine stays quiet about playheads until a UI asks for them.
      this.write("playhead on");
      // Development knob for latency tests: DAWDAW_BUFFER=128 pnpm dev
      const buffer = process.env["DAWDAW_BUFFER"];
      if (buffer) this.send(`buffer ${buffer}`);
      // Same idea: DAWDAW_SAMPLE=/path/to/file.wav pnpm dev starts with a sample already loaded.
      const sample = process.env["DAWDAW_SAMPLE"];
      if (sample) this.load(0, sample);
    });
    child.stderr.on("data", (data) => console.error(`[engine] ${String(data).trimEnd()}`));

    // Writing to a dead engine raises EPIPE; write() already guards against it.
    child.stdin.on("error", () => {});
    child.on("error", (err) => console.error(`[engine] failed to start: ${err.message}`));
    child.on("exit", (code, signal) => {
      this.ready = false;
      this.child = null;
      console.log(`[engine] exited (${code ?? signal})`);
    });
  }

  /** For commands that come from the renderer. Anything not on the allow list is dropped. */
  send(command: unknown): void {
    if (typeof command !== "string" || !ALLOWED_COMMAND.test(command)) return;
    this.write(command);
  }

  /** Asks the engine to load an audio file into a track. Only call this with a path the user picked. */
  load(track: number, path: string): void {
    if (!Number.isInteger(track) || track < 0 || track >= TRACK_COUNT) return;
    if (/[\r\n]/.test(path)) return; // a newline would smuggle in a second command
    this.write(`track ${track} load ${path}`);
  }

  stop(): void {
    const child = this.child;
    if (!child) return;
    child.stdin.write("quit\n");
    setTimeout(() => child.kill(), 1000).unref();
  }

  /** Handles the event lines the engine prints on its own. Returns true if the line was one. */
  private handleEvent(line: string): boolean {
    if (line.startsWith("playhead ")) {
      // "playhead <track> <count> <position>..." -- the count is redundant, the positions are what matter.
      const [, track, , ...positions] = line.split(" ").map(Number);
      if (isTrack(track) && positions.every(Number.isFinite)) this.handlers.onPlayhead(track, positions);
      return true;
    }

    if (line.startsWith("transport ")) {
      // "transport <playing 0|1> <bpm> <bar> <beat> <metronome 0|1> <step>"
      const match = /^transport ([01]) (\S+) (\d+) (\d+) ([01]) (\d+)$/.exec(line);
      if (match && Number.isFinite(Number(match[2]))) {
        this.handlers.onTransport({
          playing: match[1] === "1",
          bpm: Number(match[2]),
          bar: Number(match[3]),
          beat: Number(match[4]),
          metronome: match[5] === "1",
          step: Number(match[6]),
        });
      }
      return true;
    }

    if (line.startsWith("pattern ")) {
      // "pattern <track> <length> <one entry per step>", each "-" or "<note>/<velocity>"
      const [, track, length, ...tokens] = line.split(" ");
      const pattern: Pattern = tokens.map((token) => {
        const match = /^(\d+)\/(\d+)$/.exec(token);
        return match ? { note: Number(match[1]), velocity: Number(match[2]) } : null;
      });
      if (isTrack(Number(track)) && Number(length) === pattern.length && pattern.length >= 1 && pattern.length <= PATTERN_STEPS) this.handlers.onPattern(Number(track), pattern);
      return true;
    }

    if (line.startsWith("params ")) {
      // "params <track> <start> <end> <loopStart> <loopEnd> <loop 0|1> <tune> <gain dB> <beats>"
      const match = /^params (\d+) (\S+) (\S+) (\S+) (\S+) ([01]) (\S+) (\S+) (\S+)$/.exec(line);
      if (match) {
        const [track, start, end, loopStart, loopEnd, tune, gainDb, beats] = [1, 2, 3, 4, 5, 7, 8, 9].map((i) => Number(match[i]));
        if (isTrack(track) && [start, end, loopStart, loopEnd, tune, gainDb, beats].every(Number.isFinite)) {
          this.handlers.onParams(track, {
            start: start!,
            end: end!,
            loopStart: loopStart!,
            loopEnd: loopEnd!,
            loop: match[6] === "1",
            tune: tune!,
            gainDb: gainDb!,
            beats: beats!,
          });
        }
      }
      return true;
    }

    if (line.startsWith("sample ")) {
      const match = /^sample (\d+) (\S+) (\S+) (\d+) (.+)$/.exec(line);
      this.pendingInfo = match
        ? {
            track: Number(match[1]),
            info: { seconds: Number(match[2]), sampleRate: Number(match[3]), channels: Number(match[4]), name: match[5]! },
          }
        : null;
      return true;
    }

    if (line.startsWith("peaks ")) {
      // "peaks <track> <N> <N lowest> <N highest>"
      const parts = line.split(" ");
      const track = Number(parts[1]);
      const count = Number(parts[2]);
      const values = parts.slice(3).map(Number);
      const pending = this.pendingInfo;
      this.pendingInfo = null;

      if (pending && pending.track === track && isTrack(track) && values.length === count * 2 && values.every(Number.isFinite)) {
        this.handlers.onSample(track, { ...pending.info, peakMin: values.slice(0, count), peakMax: values.slice(count) });
      }
      return true;
    }

    return false;
  }

  // Drops the line silently if the engine is not ready yet.
  private write(line: string): void {
    if (!this.ready || !this.child) return;
    this.child.stdin.write(`${line}\n`);
  }
}

function isTrack(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0 && value < TRACK_COUNT;
}
