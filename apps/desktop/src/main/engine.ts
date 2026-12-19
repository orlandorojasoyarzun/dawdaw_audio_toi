import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import type { LoadedSample } from "../shared/sample";

// The only commands the renderer is allowed to forward to the engine.
// "load" is deliberately missing: only the main process may tell the engine which file to read.
const ALLOWED_COMMAND = /^(noteOn \d{1,3}( \d{1,3})?|noteOff( \d{1,3})?|buffer \d{2,4})$/;

/** What the engine reports on its own, without being asked. */
export interface EngineHandlers {
  onSample(sample: LoadedSample): void;
  /** Where each sounding note is in the sample, 0..1. Empty when nothing is sounding. */
  onPlayhead(positions: number[]): void;
}

/** Runs the C++ audio engine as a child process and talks to it in text lines over stdio. */
export class EngineProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private readonly binaryPath: string;
  private readonly handlers: EngineHandlers;
  // The "sample" line arrives first; it waits here for the "peaks" line that completes it.
  private pendingInfo: Omit<LoadedSample, "peakMin" | "peakMax"> | null = null;

  constructor(binaryPath: string, handlers: EngineHandlers) {
    this.binaryPath = binaryPath;
    this.handlers = handlers;
  }

  start(): void {
    const child = spawn(this.binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;

    createInterface({ input: child.stdout }).on("line", (line) => {
      // Playhead lines arrive about 50 times a second; keep them out of the log.
      if (!line.startsWith("playhead ")) {
        console.log(`[engine] ${line.length > 120 ? `${line.slice(0, 120)}…` : line}`);
      }
      if (this.handleEvent(line)) return;
      if (line !== "ready") return;

      this.ready = true;
      // Development knob for latency tests: DAWDAW_BUFFER=128 pnpm dev
      const buffer = process.env["DAWDAW_BUFFER"];
      if (buffer) this.send(`buffer ${buffer}`);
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

  /** Asks the engine to load an audio file. Only call this with a path the user picked. */
  load(path: string): void {
    if (/[\r\n]/.test(path)) return; // a newline would smuggle in a second command
    this.write(`load ${path}`);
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
      // "playhead <count> <position>..." -- the count is redundant, the positions are what matter.
      const positions = line.split(" ").slice(2).map(Number);
      if (positions.every(Number.isFinite)) this.handlers.onPlayhead(positions);
      return true;
    }

    if (line.startsWith("sample ")) {
      const match = /^sample (\S+) (\S+) (\d+) (.+)$/.exec(line);
      this.pendingInfo = match
        ? { seconds: Number(match[1]), sampleRate: Number(match[2]), channels: Number(match[3]), name: match[4]! }
        : null;
      return true;
    }

    if (line.startsWith("peaks ")) {
      const parts = line.split(" ");
      const count = Number(parts[1]);
      const values = parts.slice(2).map(Number);
      const info = this.pendingInfo;
      this.pendingInfo = null;

      if (info && values.length === count * 2 && values.every(Number.isFinite)) {
        this.handlers.onSample({ ...info, peakMin: values.slice(0, count), peakMax: values.slice(count) });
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
