import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

import { MAX_CLIPS, MAX_SLICES, PATTERN_STEPS, PLAY_ORDERS, TRACK_COUNT, type Channel, type Clip, type ExportEvent, type ExportOptions, type LoadedSample, type Pattern, type PlayOrder, type SamplerParams, type Transport } from "../shared/sample";
import { commandsBetween, History, type SongState } from "./history";
import { DEFAULT_PARAMS, emptyPattern, type Project } from "./project";

// The values of a "params" line from the engine, in the order it sends them after the track number.
const PARAMS_LINE = [
  "start", "end", "loopStart", "loopEnd", "loop", "tune", "gainDb", "beats", "attack", "decay", "sustain", "release",
  "filter", "cutoff", "resonance", "filterAmount", "filterAttack", "filterDecay", "filterSustain", "filterRelease",
  "lfoDest", "lfoShape", "lfoAmount", "lfoSync", "lfoRate", "lfoDivision", "lfoPhase",
] as const;

// The only commands the renderer is allowed to forward to the engine.
// "load" is deliberately missing: only the main process may tell the engine which file to read.
// "set" takes a plain decimal number; the engine clamps it to the parameter's range.
// "tempo" takes 20 to 300 with at most one decimal; the engine clamps it anyway.
// Everything about one track starts with "track <0-7>"; a bare "noteOff" releases every track.
const ALLOWED_COMMAND =
  /^(track [0-7] (noteOn \d{1,3}( \d{1,3})?|noteOff( \d{1,3})?|set (start|end|loopStart|loopEnd|tune|gain|beats|attack|decay|sustain|release|resonance|filterAmount|filterAttack|filterDecay|filterSustain|filterRelease|lfoAmount|lfoRate|lfoPhase) -?\d{1,3}(\.\d{1,4})?|set cutoff \d{2,5}(\.\d)?|set filter [0-3]|set lfoDest [0-3]|set lfoShape [0-5]|set lfoSync [01]|set lfoDivision [0-7]|set loop [01]|set slice [01]|slices (add \d(\.\d{1,4})?|move (\d|[12]\d|3[01]) \d(\.\d{1,4})?|delete (\d|[12]\d|3[01])|clear|grid (4|8|16)|detect (0|1|0\.\d{1,2}))|step (\d|1[0-5]) (off|\d{1,3}( \d{1,3})?( tie)?)|clear|length ([1-9]|1[0-6])|clip (\d|[12]\d|3[01]) (new \d{1,2} \d{1,2}|move \d{1,2}|size \d{1,2}|duplicate|delete|step (\d|1[0-5]) (off|\d{1,3}( \d{1,3})?( tie)?)|clear|length ([1-9]|1[0-6])|random \d{1,3} (chromatic|major|minor|pentatonic|blues) \d{1,3} \d{1,3} \d{1,2})|volume -?\d{1,2}(\.\d)?|mute (on|off)|order (forward|backward|random)|solo (on|off)|random \d{1,3} (chromatic|major|minor|pentatonic|blues) \d{1,3} \d{1,3} \d{1,2})|noteOff|buffer \d{2,4}|tempo \d{2,3}(\.\d)?|transport (play|stop)|metronome (on|off)|record (on|off|follow [0-7])|master volume -?\d{1,2}(\.\d)?)$/;

// How long the song must be still before an edit counts as done, and how long an undo is given to show in the copy.
const SETTLE_MS = 400;

/** What the engine reports on its own, without being asked. */
export interface EngineHandlers {
  /** A sample was loaded into a track, or (null) the track was emptied. */
  onSample(track: number, sample: LoadedSample | null): void;
  /** The knob values of a track, after every change and after every load. */
  onParams(track: number, params: SamplerParams): void;
  /** Where each sounding note of a track is in its sample, 0..1. Empty when the track is silent. */
  onPlayhead(track: number, positions: number[]): void;
  /** The cutoff of the filter of each sounding note of a track, in Hz, with its envelope and LFO in it. Empty when none is. */
  onLiveCutoff(track: number, cutoffs: number[]): void;
  /** The clock: after every change, and at every beat while it runs. */
  onTransport(transport: Transport): void;
  /** A track's pattern, after every change to it. */
  onPattern(track: number, pattern: Pattern): void;
  /** A clip was made or changed (`clip`), or deleted (null). */
  onClip(track: number, slot: number, clip: Clip | null): void;
  /** The step a track is playing now: of the clip in `slot` (-1: the track's own pattern), or null when it plays none. */
  onStepNow(track: number, now: { slot: number; step: number } | null): void;
  /** The order a track plays its steps in, after every change to it. */
  onOrder(track: number, order: PlayOrder): void;
  /** A track's fader and mute switch, after every change to them. */
  onChannel(track: number, channel: Channel): void;
  /** How loud each track is playing, then the master, in whole dB (-60 = silence); about 50 times a second while it changes. */
  onLevels(levels: number[]): void;
  /** The master fader in dB, after every change to it. */
  onMaster(volumeDb: number): void;
  /** An export that runs: its progress, and how it ended. */
  onExport(event: ExportEvent): void;
}

/** Runs the C++ audio engine as a child process and talks to it in text lines over stdio. */
export class EngineProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private readonly binaryPath: string;
  private readonly handlers: EngineHandlers;
  // The "sample" line arrives first; it waits here for the "peaks" line that completes it.
  private pendingInfo: { track: number; info: Omit<LoadedSample, "peakMin" | "peakMax"> } | null = null;

  // What a project file needs, as the engine last reported it. The engine owns the real state; this is a copy.
  private readonly requestedPaths: (string | null)[] = Array.from({ length: TRACK_COUNT }, () => null);
  private readonly samplePaths: (string | null)[] = Array.from({ length: TRACK_COUNT }, () => null);
  // Samples a project named but that were not found: kept, so saving again does not lose where they were.
  private readonly absentPaths: (string | null)[] = Array.from({ length: TRACK_COUNT }, () => null);
  private readonly paramsOf: SamplerParams[] = Array.from({ length: TRACK_COUNT }, () => DEFAULT_PARAMS);
  private readonly patternsOf: Pattern[] = Array.from({ length: TRACK_COUNT }, () => emptyPattern(PATTERN_STEPS));
  private readonly clipsOf: (Clip | null)[][] = Array.from({ length: TRACK_COUNT }, () => Array.from({ length: MAX_CLIPS }, () => null));
  private readonly channelOf: Channel[] = Array.from({ length: TRACK_COUNT }, () => ({ volumeDb: 0, muted: false, solo: false }));
  private readonly orderOf: PlayOrder[] = Array.from({ length: TRACK_COUNT }, () => "forward");
  private masterDb = 0;
  private exportFormats: string[] = ["wav", "flac"];
  private exporting = false;
  private exportStarting = false; // the "export" command is written but "ok export" has not come back
  private tempo = 120;
  private metronome = false;

  // Undo: the composed part of the song is kept after each burst of edits. `quietUntil` holds the commits back while an undo settles.
  private readonly history = new History(100);
  private settleTimer: NodeJS.Timeout | null = null;
  private quietUntil = 0;

  constructor(binaryPath: string, handlers: EngineHandlers) {
    this.binaryPath = binaryPath;
    this.handlers = handlers;
  }

  start(): void {
    const child = spawn(this.binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;

    createInterface({ input: child.stdout }).on("line", (line) => {
      // Playhead lines arrive about 50 times a second and transport lines at every beat; keep them out of the log.
      if (!line.startsWith("playhead ") && !line.startsWith("livecutoff ") && !line.startsWith("transport ") && !line.startsWith("levels ") && !line.startsWith("stepnow ") && !line.startsWith("export progress ")) {
        console.log(`[engine] ${line.length > 120 ? `${line.slice(0, 120)}…` : line}`);
      }
      if (this.handleEvent(line)) return;
      if (line !== "ready") return;

      this.ready = true;
      // The engine stays quiet about playheads until a UI asks for them.
      this.write("playhead on");
      this.write("export formats");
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
      if (this.exporting) {
        this.exporting = false;
        this.exportStarting = false;
        this.handlers.onExport({ state: "error", message: "the engine stopped" });
      }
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
    this.requestedPaths[track] = path; // becomes the track's sample once the engine confirms the load
    this.write(`track ${track} load ${path}`);
  }

  /** The formats the engine can write: "mp3" is missing when it was built without LAME. */
  formats(): string[] {
    return this.exportFormats;
  }

  /** True from the moment an export starts until the engine says how it ended. */
  isExporting(): boolean {
    return this.exporting;
  }

  /** Asks the engine to write the song to `path`. Only call this with a path the user picked, and options that `validExport` accepted. */
  exportTo(options: ExportOptions, path: string): boolean {
    if (!this.ready || !this.child || this.exporting || /[\r\n]/.test(path) || !validExport(options, this.exportFormats)) return false;
    const normalize = options.normalizeDb === null ? "off" : options.normalizeDb.toFixed(1);
    this.exporting = true;
    this.exportStarting = true;
    this.write(`export ${options.format} ${options.quality} ${options.sampleRate} ${options.firstBar} ${options.lastBar} ${options.tailSeconds.toFixed(1)} ${normalize} ${path}`);
    return true;
  }

  cancelExport(): void {
    if (this.exporting) this.write("export cancel");
  }

  /** Everything a project file keeps, as the engine last reported it. */
  snapshot(): Project {
    return {
      tempo: this.tempo,
      metronome: this.metronome,
      master: this.masterDb,
      tracks: Array.from({ length: TRACK_COUNT }, (_, i) => ({
        sample: this.samplePaths[i] ?? this.absentPaths[i]!,
        params: this.paramsOf[i]!,
        volumeDb: this.channelOf[i]!.volumeDb,
        muted: this.channelOf[i]!.muted,
        order: this.orderOf[i]!,
        pattern: this.patternsOf[i]!,
        clips: this.clipsOf[i]!.filter((clip): clip is Clip => clip !== null),
      })),
    };
  }

  /** Rebuilds the engine's state from a project: stops the clock, then replays tracks, patterns and tempo.
      Returns the names of the samples that could not be found; those tracks keep their pattern and knobs, but are silent. */
  restore(project: Project): string[] {
    const missing: string[] = [];
    this.write("transport stop");
    this.write("noteOff");

    for (const [index, track] of project.tracks.entries()) {
      const prefix = `track ${index}`;
      this.absentPaths[index] = null;
      if (track.sample !== null && existsSync(track.sample)) {
        this.load(index, track.sample);
      } else {
        this.write(`${prefix} unload`);
        if (track.sample !== null) {
          missing.push(basename(track.sample));
          this.absentPaths[index] = track.sample;
        }
      }

      // A fresh region is 0..1, so the ends are set first when they move towards each other.
      const p = track.params;
      this.write(`${prefix} set end ${p.end}`);
      this.write(`${prefix} set start ${p.start}`);
      this.write(`${prefix} set loopEnd ${p.loopEnd}`);
      this.write(`${prefix} set loopStart ${p.loopStart}`);
      this.write(`${prefix} set loop ${p.loop ? 1 : 0}`);
      this.write(`${prefix} set tune ${p.tune}`);
      this.write(`${prefix} set gain ${p.gainDb}`);
      this.write(`${prefix} set beats ${p.beats}`);
      this.write(`${prefix} set attack ${p.attack.toFixed(3)}`);
      this.write(`${prefix} set decay ${p.decay.toFixed(3)}`);
      this.write(`${prefix} set sustain ${p.sustain.toFixed(3)}`);
      this.write(`${prefix} set release ${p.release.toFixed(3)}`);
      this.write(`${prefix} set filter ${p.filter}`);
      this.write(`${prefix} set cutoff ${p.cutoff.toFixed(1)}`);
      this.write(`${prefix} set resonance ${p.resonance.toFixed(3)}`);
      this.write(`${prefix} set filterAmount ${p.filterAmount.toFixed(3)}`);
      this.write(`${prefix} set filterAttack ${p.filterAttack.toFixed(3)}`);
      this.write(`${prefix} set filterDecay ${p.filterDecay.toFixed(3)}`);
      this.write(`${prefix} set filterSustain ${p.filterSustain.toFixed(3)}`);
      this.write(`${prefix} set filterRelease ${p.filterRelease.toFixed(3)}`);
      this.write(`${prefix} set lfoDest ${p.lfoDest}`);
      this.write(`${prefix} set lfoShape ${p.lfoShape}`);
      this.write(`${prefix} set lfoAmount ${p.lfoAmount.toFixed(3)}`);
      this.write(`${prefix} set lfoSync ${p.lfoSync ? 1 : 0}`);
      this.write(`${prefix} set lfoRate ${p.lfoRate.toFixed(2)}`);
      this.write(`${prefix} set lfoDivision ${p.lfoDivision}`);
      this.write(`${prefix} set lfoPhase ${p.lfoPhase.toFixed(3)}`);
      // The points belong to the file, which was loaded above and cleared them: they come back now, then the switch.
      this.write(`${prefix} slices set ${p.slices.map((point) => point.toFixed(4)).join(" ")}`.trimEnd());
      this.write(`${prefix} set slice ${p.slice ? 1 : 0}`);

      this.write(`${prefix} volume ${track.volumeDb}`);
      this.write(`${prefix} mute ${track.muted ? "on" : "off"}`);
      this.write(`${prefix} solo off`); // solo belongs to this session, not to the project
      this.write(`${prefix} order ${track.order}`);

      // The clips: the ones the track has are deleted first, then the project's are made, in slots 0, 1, 2...
      for (const old of this.clipsOf[index]!) {
        if (old) this.write(`${prefix} clip ${old.slot} delete`);
      }
      for (const [slot, clip] of track.clips.entries()) {
        this.write(`${prefix} clip ${slot} new ${clip.start} ${clip.bars}`);
        for (const [step, entry] of clip.pattern.entries()) {
          if (entry) this.write(`${prefix} clip ${slot} step ${step} ${entry.note} ${entry.velocity}${entry.tie ? " tie" : ""}`);
        }
        this.write(`${prefix} clip ${slot} length ${clip.pattern.length}`);
      }

      // All 16 steps are written while the pattern is still long enough to hold them.
      this.write(`${prefix} length ${PATTERN_STEPS}`);
      this.write(`${prefix} clear`);
      for (const [step, entry] of track.pattern.entries()) {
        if (entry) this.write(`${prefix} step ${step} ${entry.note} ${entry.velocity}${entry.tie ? " tie" : ""}`);
      }
      this.write(`${prefix} length ${track.pattern.length}`);
    }

    this.write(`master volume ${project.master}`);
    this.write(`tempo ${project.tempo}`);
    this.write(`metronome ${project.metronome ? "on" : "off"}`);
    return missing;
  }

  /** Forgets the undo history: for a project that was just opened or started. */
  resetHistory(): void {
    this.history.reset();
    this.quietUntil = Date.now() + SETTLE_MS; // the project is still being written to the engine
    this.schedule();
  }

  /** Takes the song back to how it was before the last edit. False when there is nothing to undo. */
  undo(): boolean {
    return this.travel("undo");
  }

  /** Brings back what undo took away. False when there is nothing to redo. */
  redo(): boolean {
    return this.travel("redo");
  }

  private travel(way: "undo" | "redo"): boolean {
    if (!this.ready) return false;
    this.flush();
    const move = way === "undo" ? this.history.undo() : this.history.redo();
    if (!move) return false;
    // The difference is taken between the two kept states, not with the copy, which lags behind while earlier changes are still coming in.
    for (const command of commandsBetween(move.from, move.to)) this.write(command);
    this.quietUntil = Date.now() + SETTLE_MS;
    this.schedule();
    return true;
  }

  /** The composed part of the song, as the engine last reported it. */
  private current(): SongState {
    return structuredClone({
      tempo: this.tempo,
      tracks: Array.from({ length: TRACK_COUNT }, (_, i) => ({
        pattern: this.patternsOf[i]!,
        clips: this.clipsOf[i]!,
        order: this.orderOf[i]!,
        slice: this.paramsOf[i]!.slice,
        slices: this.paramsOf[i]!.slices,
      })),
    });
  }

  /** Called just before the engine's report of a change is taken in: the first one keeps how the song was, the rest wait for a pause. */
  private touch(): void {
    if (this.history.empty && Date.now() >= this.quietUntil) this.history.commit(this.current());
    this.schedule();
  }

  private schedule(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.flush(), Math.max(SETTLE_MS, this.quietUntil - Date.now()));
    this.settleTimer.unref();
  }

  /** Keeps the song as it is now as a step of the history, unless an undo is still settling. */
  private flush(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    if (Date.now() < this.quietUntil) return;
    this.history.commit(this.current());
  }

  stop(): void {
    const child = this.child;
    if (!child) return;
    child.stdin.write("quit\n");
    setTimeout(() => child.kill(), 1000).unref();
  }

  /** Handles the event lines the engine prints on its own. Returns true if the line was one. */
  private handleEvent(line: string): boolean {
    if (this.exportStarting && (line === "ok export" || line.startsWith("error "))) {
      // The answer to the command that began the export: "ok export", or why the engine would not.
      this.exportStarting = false;
      if (line !== "ok export") {
        this.exporting = false;
        this.handlers.onExport({ state: "error", message: line.slice("error ".length) });
      }
      return true;
    }

    if (line.startsWith("export ")) {
      // "export formats wav flac [mp3]", "export progress <0..1>", "export done <path>", "export error <reason>", "export cancelled"
      const rest = line.slice("export ".length);
      if (rest.startsWith("formats ")) this.exportFormats = rest.slice("formats ".length).split(" ");
      else if (rest.startsWith("progress ")) {
        const value = Number(rest.slice("progress ".length));
        if (Number.isFinite(value)) this.handlers.onExport({ state: "progress", value });
      } else if (rest.startsWith("done ")) {
        this.exporting = false;
        this.handlers.onExport({ state: "done", path: rest.slice("done ".length) });
      } else if (rest.startsWith("error ")) {
        this.exporting = false;
        this.handlers.onExport({ state: "error", message: rest.slice("error ".length) });
      } else if (rest === "cancelled") {
        this.exporting = false;
        this.handlers.onExport({ state: "cancelled" });
      }
      return true;
    }

    if (line.startsWith("livecutoff ")) {
      // "livecutoff <track> <count> <Hz>..." -- like the playheads, the count is redundant.
      const [, track, , ...cutoffs] = line.split(" ").map(Number);
      if (isTrack(track) && cutoffs.every(Number.isFinite)) this.handlers.onLiveCutoff(track, cutoffs);
      return true;
    }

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
        if (Number(match[2]) !== this.tempo) this.touch();
        this.tempo = Number(match[2]);
        this.metronome = match[5] === "1";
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

    if (line.startsWith("clip ")) {
      // "clip <track> <slot> gone", or "clip <track> <slot> <start> <bars> <length> <one entry per step>"
      const [, track, slot, start, bars, length, ...tokens] = line.split(" ");
      if (!isTrack(Number(track)) || !Number.isInteger(Number(slot)) || Number(slot) < 0 || Number(slot) >= MAX_CLIPS) return true;
      if (start === "gone") {
        this.touch();
        this.clipsOf[Number(track)]![Number(slot)] = null;
        this.handlers.onClip(Number(track), Number(slot), null);
        return true;
      }
      const pattern = parseEntries(tokens);
      if (Number(length) === pattern.length && pattern.length >= 1 && pattern.length <= PATTERN_STEPS && Number.isInteger(Number(start)) && Number.isInteger(Number(bars))) {
        const clip: Clip = { slot: Number(slot), start: Number(start), bars: Number(bars), pattern };
        this.touch();
        this.clipsOf[Number(track)]![Number(slot)] = clip;
        this.handlers.onClip(Number(track), Number(slot), clip);
      }
      return true;
    }

    if (line.startsWith("pattern ")) {
      // "pattern <track> <length> <one entry per step>", each "-" or "<note>/<velocity>"
      const [, track, length, ...tokens] = line.split(" ");
      const pattern = parseEntries(tokens);
      if (isTrack(Number(track)) && Number(length) === pattern.length && pattern.length >= 1 && pattern.length <= PATTERN_STEPS) {
        this.touch();
        this.patternsOf[Number(track)] = pattern;
        this.handlers.onPattern(Number(track), pattern);
      }
      return true;
    }

    if (line.startsWith("params ")) {
      // "params <track> <start> <end> <loopStart> <loopEnd> <loop 0|1> <tune> <gain dB> <beats> <attack s> <decay s> <sustain> <release s>
      //         <filter 0-3> <cutoff Hz> <resonance> <filter amount octaves> <filter attack s> <filter decay s> <filter sustain> <filter release s>
      //         <lfo destination 0-3> <lfo shape 0-5> <lfo amount> <lfo sync 0|1> <lfo rate Hz> <lfo division 0-7> <lfo phase>"
      const parts = line.split(" ").slice(1).map(Number);
      const v = (name: (typeof PARAMS_LINE)[number]) => parts[1 + PARAMS_LINE.indexOf(name)]!;
      const whole = (name: (typeof PARAMS_LINE)[number], high: number) => Number.isInteger(v(name)) && v(name) >= 0 && v(name) <= high;
      if (
        parts.length === 1 + PARAMS_LINE.length &&
        parts.every(Number.isFinite) &&
        isTrack(parts[0]!) &&
        whole("loop", 1) &&
        whole("filter", 3) &&
        whole("lfoDest", 3) &&
        whole("lfoShape", 5) &&
        whole("lfoSync", 1) &&
        whole("lfoDivision", 7)
      ) {
        const track = parts[0]!;
        const params: SamplerParams = {
          start: v("start"),
          end: v("end"),
          loopStart: v("loopStart"),
          loopEnd: v("loopEnd"),
          loop: v("loop") === 1,
          tune: v("tune"),
          gainDb: v("gainDb"),
          beats: v("beats"),
          attack: v("attack"),
          decay: v("decay"),
          sustain: v("sustain"),
          release: v("release"),
          filter: v("filter"),
          cutoff: v("cutoff"),
          resonance: v("resonance"),
          filterAmount: v("filterAmount"),
          filterAttack: v("filterAttack"),
          filterDecay: v("filterDecay"),
          filterSustain: v("filterSustain"),
          filterRelease: v("filterRelease"),
          lfoDest: v("lfoDest"),
          lfoShape: v("lfoShape"),
          lfoAmount: v("lfoAmount"),
          lfoSync: v("lfoSync") === 1,
          lfoRate: v("lfoRate"),
          lfoDivision: v("lfoDivision"),
          lfoPhase: v("lfoPhase"),
          // The slicer has a line of its own ("slices"): a "params" line leaves it as it was.
          slice: this.paramsOf[track]!.slice,
          slices: this.paramsOf[track]!.slices,
        };
        this.paramsOf[track] = params;
        this.handlers.onParams(track, params);
      }
      return true;
    }

    if (line.startsWith("slices ")) {
      // "slices <track> <on 0|1> <count> <the point where each slice begins, in order>"
      const parts = line.split(" ").slice(1).map(Number);
      const [track, on, count] = parts;
      const points = parts.slice(3);
      if (isTrack(track!) && (on === 0 || on === 1) && Number.isInteger(count) && count === points.length && count! <= MAX_SLICES && points.every((p) => Number.isFinite(p) && p >= 0 && p <= 1)) {
        this.touch();
        const params: SamplerParams = { ...this.paramsOf[track!]!, slice: on === 1, slices: points };
        this.paramsOf[track!] = params;
        this.handlers.onParams(track!, params);
      }
      return true;
    }

    if (line.startsWith("stepnow ")) {
      // "stepnow <track> <clip slot, -1 for the track's own pattern> <step>", or "stepnow <track> off"
      const [, track, slot, step] = line.split(" ");
      if (isTrack(Number(track))) {
        if (slot === "off") this.handlers.onStepNow(Number(track), null);
        else if (Number.isInteger(Number(slot)) && Number.isInteger(Number(step))) this.handlers.onStepNow(Number(track), { slot: Number(slot), step: Number(step) });
      }
      return true;
    }

    if (line.startsWith("order ")) {
      // "order <track> <forward|backward|random>"
      const [, track, name] = line.split(" ");
      const order = PLAY_ORDERS.find((known) => known === name);
      if (isTrack(Number(track)) && order) {
        this.touch();
        this.orderOf[Number(track)] = order;
        this.handlers.onOrder(Number(track), order);
      }
      return true;
    }

    if (line.startsWith("channel ")) {
      // "channel <track> <volume dB> <muted 0|1> <solo 0|1>"
      const match = /^channel (\d+) (\S+) ([01]) ([01])$/.exec(line);
      if (match && isTrack(Number(match[1])) && Number.isFinite(Number(match[2]))) {
        const channel: Channel = { volumeDb: Number(match[2]), muted: match[3] === "1", solo: match[4] === "1" };
        this.channelOf[Number(match[1])] = channel;
        this.handlers.onChannel(Number(match[1]), channel);
      }
      return true;
    }

    if (line.startsWith("levels ")) {
      // "levels <dB of each track> <dB of the master>"
      const levels = line.split(" ").slice(1).map(Number);
      if (levels.length === TRACK_COUNT + 1 && levels.every(Number.isFinite)) this.handlers.onLevels(levels);
      return true;
    }

    if (line.startsWith("master ")) {
      const volumeDb = Number(line.slice("master ".length));
      if (Number.isFinite(volumeDb)) {
        this.masterDb = volumeDb;
        this.handlers.onMaster(volumeDb);
      }
      return true;
    }

    if (line.startsWith("unloaded ")) {
      const track = Number(line.slice("unloaded ".length));
      if (isTrack(track)) {
        this.samplePaths[track] = null;
        this.handlers.onSample(track, null);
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
        this.samplePaths[track] = this.requestedPaths[track]!;
        this.absentPaths[track] = null;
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

/** Whether the options are all within what the engine takes: the renderer is not trusted to have checked. */
export function validExport(o: ExportOptions, formats: string[]): boolean {
  const qualities: Record<string, number[]> = { wav: [16, 24, 32], flac: [16, 24], mp3: [128, 192, 256, 320] };
  return (
    typeof o === "object" && o !== null &&
    formats.includes(o.format) &&
    (qualities[o.format] ?? []).includes(o.quality) &&
    [44100, 48000, 96000].includes(o.sampleRate) &&
    !(o.format === "mp3" && o.sampleRate > 48000) &&
    Number.isInteger(o.firstBar) && Number.isInteger(o.lastBar) && o.firstBar >= 1 && o.lastBar <= 64 && o.firstBar <= o.lastBar &&
    Number.isFinite(o.tailSeconds) && o.tailSeconds >= 0 && o.tailSeconds <= 30 &&
    (o.normalizeDb === null || (Number.isFinite(o.normalizeDb) && o.normalizeDb >= -12 && o.normalizeDb <= 0))
  );
}

/** The steps of a "pattern" or "clip" line: each "-" (off) or "<note>/<velocity>", with "/t" after it for a tied step. */
function parseEntries(tokens: string[]): Pattern {
  return tokens.map((token) => {
    const match = /^(\d+)\/(\d+)(\/t)?$/.exec(token);
    if (!match) return null;
    return match[3] ? { note: Number(match[1]), velocity: Number(match[2]), tie: true } : { note: Number(match[1]), velocity: Number(match[2]) };
  });
}

function isTrack(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 0 && value < TRACK_COUNT;
}
