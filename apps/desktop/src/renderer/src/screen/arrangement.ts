import { MAX_BARS, TRACK_COUNT, type Clip, type Pattern, type PlayOrder, type Transport } from "../../../shared/sample.ts";
import { SCALES, type GeneratorSettings } from "../generator.ts";
import type { Framebuffer } from "./gfx.ts";
import { drawStatusBar } from "./status.ts";
import { CELL_H, CELL_W, COLS, GRID, INK, PAPER, SCREEN_W, SHADOW } from "./theme.ts";

/** What the Arrangement screen needs to know. */
export interface ArrangementView {
  /** The selected track, 0-based. */
  track: number;
  /** The name of the sample on each track, or null while the track is empty. */
  names: readonly (string | null)[];
  /** Whether each track is muted, and whether it is soloed. A track that is not heard (muted, or another one is soloed) has its name drawn in the lighter shade; a soloed one is marked with an S. */
  muted: readonly boolean[];
  solo: readonly boolean[];
  transport: Transport;
  /** The pattern the steps panel shows: the clip under the cursor, or the track's own looping pattern. */
  pattern: Pattern;
  /** The clips of each track. */
  clips: readonly (readonly Clip[])[];
  /** The bar the timeline cursor is on, and the first bar the timeline shows; both count from 0. */
  bar: number;
  scroll: number;
  /** Which part the keys act on: the timeline of clips, or the steps of the pattern. */
  focus: "timeline" | "steps";
  /** The clip under the cursor on the selected track, if any: the one `pattern` belongs to. */
  editing: Clip | null;
  /** How many bars the song lasts before it starts over: the end of the last clip; 0 without clips. */
  songBars: number;
  /** The step the editing keys act on, 0..15. */
  cursor: number;
  /** The step of `pattern` that is sounding now, or -1: it follows the order the track plays in. */
  playingStep: number;
  /** The order the selected track plays its steps in. */
  order: PlayOrder;
  generator: GeneratorSettings;
  /** Index into GENERATOR_FIELDS: the setting , and . change. */
  generatorField: number;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** MIDI note number as a name: 60 is C4, the middle C. */
export function noteName(note: number): string {
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

// Layout, in text rows (12 px each) and columns (8 px each).
const HEADER_ROW = 0;
const RULER_ROW = 1;
const FIRST_TRACK_ROW = 2;
const TRACK_ROWS = 2; // each track is two text rows tall
const PANEL_ROW = FIRST_TRACK_ROW + TRACK_COUNT * TRACK_ROWS; // the sequencer panel starts here

const NAME_COLS = 10; // track names on the left
const TIMELINE_X = NAME_COLS * CELL_W;
/** How many bars fit on the screen at once; 5 text cells (40 px) each, so the bar numbers sit right on the grid lines. */
export const VISIBLE_BARS = 14;
const BAR_W = 5 * CELL_W;

// The step grid inside the sequencer panel: 16 boxes of 4 text cells each.
const STEP_COL = 8;
const STEP_COLS = 4;
const STEP_BOX_W = 30;
const STEP_NUMBER_ROW = PANEL_ROW + 2;
const STEP_BOX_Y = (PANEL_ROW + 3) * CELL_H;
const STEP_BOX_H = 3 * CELL_H - 2;

function stepBoxX(index: number): number {
  return (STEP_COL + index * STEP_COLS) * CELL_W - 3;
}

/** The track row and the bar of the timeline under a point of the screen. `bar` is null over the track names. `scroll` is the first bar shown. */
export function timelineAt(x: number, y: number, scroll: number): { track: number; bar: number | null } | null {
  const row = Math.floor((y - FIRST_TRACK_ROW * CELL_H) / (TRACK_ROWS * CELL_H));
  if (y < FIRST_TRACK_ROW * CELL_H || row >= TRACK_COUNT || x < 0 || x >= SCREEN_W) return null;
  return { track: row, bar: x < TIMELINE_X ? null : scroll + Math.floor((x - TIMELINE_X) / BAR_W) };
}

/** The bar a horizontal position is over; `scroll` is the first bar shown. May be outside the timeline. */
export function barAtX(x: number, scroll: number): number {
  return scroll + Math.floor((x - TIMELINE_X) / BAR_W);
}

/** The clip under a point of the screen, and whether the point is on its right edge (the grip that resizes it). */
export function clipHitAt(x: number, y: number, scroll: number, clips: readonly (readonly Clip[])[]): { track: number; clip: Clip; edge: boolean } | null {
  const spot = timelineAt(x, y, scroll);
  if (!spot || spot.bar === null) return null;
  const clip = clips[spot.track]!.find((c) => spot.bar! >= c.start && spot.bar! < c.start + c.bars);
  if (!clip) return null;
  const endX = TIMELINE_X + (clip.start + clip.bars - scroll) * BAR_W - 1;
  return { track: spot.track, clip, edge: x >= endX - 4 };
}

/** Which step box is under a point of the screen (in pixels), or null. `anyRow` ignores the height: a drag keeps painting while the pointer wanders off the row. */
export function stepAt(x: number, y: number, length: number, anyRow = false): number | null {
  if (!anyRow && (y < STEP_BOX_Y - 2 || y >= STEP_BOX_Y + STEP_BOX_H + 2)) return null;
  for (let i = 0; i < length; i++) {
    if (x >= stepBoxX(i) - 1 && x < stepBoxX(i) + STEP_BOX_W + 1) return i;
  }
  return null;
}

/** The pattern length and the random generator's settings in one row, the selected one inverted. N picks one, , and . change it. */
function drawGenerator(fb: Framebuffer, view: ArrangementView): void {
  const g = view.generator;
  // Each button has a slot as wide as its longest text, so none moves the ones after it as its value changes.
  const slots = [10, 9, 11, 13, 9, 10, 11];
  const labels = [
    `STEPS:${String(view.pattern.length).padStart(2)}`,
    `ORD:${{ forward: "FWD", backward: "BWD", random: "RND" }[view.order]}`,
    `DENS:${String(g.density).padStart(3)}%`,
    `SCALE:${SCALES[g.scale]!.label}`,
    `ROOT:${NOTE_NAMES[g.root]!}`,
    `LOW:${noteName(g.low)}`,
    `HIGH:${noteName(g.high)}`,
  ];

  const row = PANEL_ROW + 7;
  let col = 1;
  for (const [i, label] of labels.entries()) {
    const text = `[${label}]`;
    const selected = i === view.generatorField;
    fb.text(col, row, text, selected ? PAPER : INK, selected ? INK : undefined);
    col += slots[i]! + 1;
  }
}

/** The 16 steps of the selected track: a filled box with its note where a step is on, an empty one where it is off. */
function drawSequencer(fb: Framebuffer, view: ArrangementView): void {
  fb.rect(0, PANEL_ROW * CELL_H, SCREEN_W, 1, INK);
  const where = view.editing
    ? view.editing.bars === 1
      ? `CLIP BAR ${view.editing.start + 1}`
      : `CLIP BARS ${view.editing.start + 1}-${view.editing.start + view.editing.bars}`
    : view.clips[view.track]!.length > 0
      ? "LOOP (OFF)" // the track has clips, so its own pattern does not play
      : "LOOP";
  fb.text(0, PANEL_ROW, ` SEQUENCER  TRACK ${view.track + 1}  ${where} `, PAPER, INK);

  const here = view.pattern[view.cursor];
  const info = here ? `STEP ${view.cursor + 1}/${view.pattern.length}  ${noteName(here.note)} (${here.note})  VEL ${here.velocity}${here.tie ? "  TIE" : ""}` : `STEP ${view.cursor + 1}/${view.pattern.length}  OFF`;
  fb.text(COLS - info.length - 1, PANEL_ROW, info, INK);

  const playing = view.playingStep;
  const length = view.pattern.length;
  for (let i = 0; i < length; i++) {
    const x = stepBoxX(i);
    const step = view.pattern[i];

    // The number of the step; the first of each beat is darker.
    fb.text(STEP_COL + i * STEP_COLS, STEP_NUMBER_ROW, String(i + 1).padStart(2), i % 4 === 0 ? INK : SHADOW);
    // The cursor of the transport: a bar over the step that is sounding.
    if (i === playing) fb.rect(x, (PANEL_ROW + 1) * CELL_H + 4, STEP_BOX_W, 4, INK);

    if (step) {
      fb.rect(x, STEP_BOX_Y, STEP_BOX_W, STEP_BOX_H, INK);
      // The velocity: a bar up the right side of the box, as tall as the note is hard.
      const bar = Math.max(1, Math.round((step.velocity / 127) * (STEP_BOX_H - 6)));
      fb.rect(x + STEP_BOX_W - 3, STEP_BOX_Y + STEP_BOX_H - 4 - bar, 2, bar, PAPER); // at the edge: a name like D#4 fills the rest of the box
      fb.text(STEP_COL + i * STEP_COLS, PANEL_ROW + 4, noteName(step.note), PAPER);
      if (step.tie) {
        // A tie: a line under the note, and a bridge to the next box, as if the box went on.
        fb.rect(x + 3, STEP_BOX_Y + STEP_BOX_H - 6, STEP_BOX_W - 9, 2, PAPER); // stops short of the velocity bar, on the same bottom edge
        if (i + 1 < length) fb.rect(x + STEP_BOX_W, STEP_BOX_Y + STEP_BOX_H / 2 - 2, stepBoxX(i + 1) - x - STEP_BOX_W, 4, INK);
      }
    } else {
      fb.frame(x, STEP_BOX_Y, STEP_BOX_W, STEP_BOX_H, SHADOW);
    }
    // The editing cursor: a second frame around the box.
    if (i === view.cursor) fb.frame(x - 2, STEP_BOX_Y - 2, STEP_BOX_W + 4, STEP_BOX_H + 4, INK);
  }

  drawGenerator(fb, view);
  if (view.focus === "steps") {
    fb.text(1, PANEL_ROW + 8, "L/R:STEP ENTER:ON/OFF L:TIE SHIFT+UP/DN:NOTE ALT+UP/DN:VELOCITY BKSP:CLEAR", SHADOW);
    fb.text(1, PANEL_ROW + 9, "N:SETTING ,/.:CHANGE (SHIFT = BIG STEP) R:RANDOM D:ORDER ESC:TIMELINE", SHADOW);
  } else {
    fb.text(1, PANEL_ROW + 8, "TIMELINE  L/R:BAR UP/DN:TRACK ENTER:NEW CLIP / EDIT STEPS ,/.:SIZE N:SETTINGS", SHADOW);
    fb.text(1, PANEL_ROW + 9, "SHIFT+L/R:MOVE CLIP  CMD+D:DUPLICATE  BKSP:DELETE CLIP", SHADOW);
  }
}

/** The clips of every track as blocks on the timeline; a tick for every step that is on. */
function drawClips(fb: Framebuffer, view: ArrangementView): void {
  const first = view.scroll;
  const last = first + VISIBLE_BARS;
  for (let t = 0; t < TRACK_COUNT; t++) {
    const y = (FIRST_TRACK_ROW + t * TRACK_ROWS) * CELL_H + 2;
    const h = TRACK_ROWS * CELL_H - 5;
    for (const clip of view.clips[t]!) {
      const from = Math.max(clip.start, first);
      const to = Math.min(clip.start + clip.bars, last);
      if (to <= from) continue;

      const x = TIMELINE_X + (from - first) * BAR_W + 1;
      const w = (to - from) * BAR_W - 2;
      fb.rect(x, y, w, h, clip === view.editing ? SHADOW : INK);

      for (let bar = from; bar < to; bar++) {
        const barX = TIMELINE_X + (bar - first) * BAR_W + 2;
        for (let s = 0; s < 16; s++) {
          // The pattern repeats inside the clip; one shorter than a bar starts over within it.
          if (clip.pattern[((bar - clip.start) * 16 + s) % clip.pattern.length]) fb.rect(barX + Math.floor((s * 36) / 16), y + 4, 1, h - 8, PAPER);
        }
      }
    }
  }
}

/** Tracks over a bar ruler: the clips on the timeline, and below them the step sequencer. */
export function drawArrangement(fb: Framebuffer, view: ArrangementView): void {
  fb.clear(PAPER);

  fb.text(0, HEADER_ROW, " DAWDAW  ARRANGEMENT ", PAPER, INK);
  fb.rect(21 * CELL_W, HEADER_ROW * CELL_H, SCREEN_W - 21 * CELL_W, CELL_H, INK);
  const hint = "TAB:NEXT UP/DN:TRACK SPC:PLAY ?:HELP ";
  fb.text(COLS - hint.length, HEADER_ROW, hint, PAPER, INK);

  // Ruler: a bar number at the start of every bar.
  for (let bar = 0; bar < VISIBLE_BARS; bar++) {
    fb.text(NAME_COLS + Math.floor((bar * BAR_W) / CELL_W), RULER_ROW, String(view.scroll + bar + 1), INK);
  }

  // Tracks.
  const gridTop = FIRST_TRACK_ROW * CELL_H;
  const gridHeight = TRACK_COUNT * TRACK_ROWS * CELL_H;
  for (let t = 0; t < TRACK_COUNT; t++) {
    const row = FIRST_TRACK_ROW + t * TRACK_ROWS;
    const y = row * CELL_H;
    const selected = t === view.track;

    const soloed = view.solo[t] === true;
    const muted = view.muted[t] === true || (!soloed && view.solo.some(Boolean));
    fb.text(0, row, `${soloed ? "S" : " "}${t + 1} ${view.names[t] ?? "EMPTY"}`.slice(0, NAME_COLS - 1).padEnd(NAME_COLS), selected ? PAPER : muted ? SHADOW : INK, selected ? (muted ? SHADOW : INK) : PAPER);
    fb.dottedH(0, y + TRACK_ROWS * CELL_H - 1, SCREEN_W, GRID);
    if (selected) fb.dither(TIMELINE_X, y, SCREEN_W - TIMELINE_X, TRACK_ROWS * CELL_H - 1, GRID);
  }
  for (let bar = 0; bar <= VISIBLE_BARS; bar++) {
    const x = Math.min(SCREEN_W - 1, TIMELINE_X + bar * BAR_W);
    fb.dottedV(x, gridTop, gridHeight, (view.scroll + bar) % 4 === 0 ? SHADOW : GRID);
  }

  drawClips(fb, view);

  // Where the song starts over.
  if (view.songBars > view.scroll && view.songBars <= view.scroll + VISIBLE_BARS) {
    fb.dottedV(TIMELINE_X + (view.songBars - view.scroll) * BAR_W, gridTop, gridHeight, INK);
  }

  // The cursor: a bracket above and below the selected bar of the selected track.
  if (view.bar >= view.scroll && view.bar < view.scroll + VISIBLE_BARS && view.bar < MAX_BARS) {
    const x = TIMELINE_X + (view.bar - view.scroll) * BAR_W;
    const y = (FIRST_TRACK_ROW + view.track * TRACK_ROWS) * CELL_H;
    const shade = view.focus === "timeline" ? INK : SHADOW;
    fb.rect(x, y, BAR_W, 2, shade);
    fb.rect(x, y + TRACK_ROWS * CELL_H - 3, BAR_W, 2, shade);
  }

  // The playhead on the timeline, inverted so that it shows over a clip too.
  if (view.transport.playing && view.songBars > 0) {
    const position = (view.transport.step % (view.songBars * 16)) / 16;
    const x = TIMELINE_X + Math.floor((position - view.scroll) * BAR_W);
    if (x >= TIMELINE_X && x < SCREEN_W) fb.invertColumn(x, gridTop, gridHeight);
  }

  drawSequencer(fb, view);

  drawStatusBar(fb, view.transport);
}
