import { TRACK_COUNT, type Pattern, type Transport } from "../../../shared/sample.ts";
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
  transport: Transport;
  /** The selected track's pattern. */
  pattern: Pattern;
  /** The step the editing keys act on, 0..15. */
  cursor: number;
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
const BARS = 14; // 5 text cells (40 px) each, so the bar numbers sit right on the grid lines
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

/** Which step box is under a point of the screen (in pixels), or null. */
export function stepAt(x: number, y: number, length: number): number | null {
  if (y < STEP_BOX_Y - 2 || y >= STEP_BOX_Y + STEP_BOX_H + 2) return null;
  for (let i = 0; i < length; i++) {
    if (x >= stepBoxX(i) - 1 && x < stepBoxX(i) + STEP_BOX_W + 1) return i;
  }
  return null;
}

/** The pattern length and the random generator's settings in one row, the selected one inverted. N picks one, , and . change it. */
function drawGenerator(fb: Framebuffer, view: ArrangementView): void {
  const g = view.generator;
  // Each button has a slot as wide as its longest text, so none moves the ones after it as its value changes.
  const slots = [10, 11, 13, 9, 10, 11];
  const labels = [
    `STEPS:${String(view.pattern.length).padStart(2)}`,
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
  fb.text(col, row, "R:GO", INK);
}

/** The 16 steps of the selected track: a filled box with its note where a step is on, an empty one where it is off. */
function drawSequencer(fb: Framebuffer, view: ArrangementView): void {
  fb.rect(0, PANEL_ROW * CELL_H, SCREEN_W, 1, INK);
  fb.text(0, PANEL_ROW, ` SEQUENCER  TRACK ${view.track + 1} `, PAPER, INK);

  const here = view.pattern[view.cursor];
  const info = here ? `STEP ${view.cursor + 1}/${view.pattern.length}  ${noteName(here.note)} (${here.note})  VEL ${here.velocity}` : `STEP ${view.cursor + 1}/${view.pattern.length}  OFF`;
  fb.text(COLS - info.length - 1, PANEL_ROW, info, INK);

  const playing = view.transport.playing ? view.transport.step % view.pattern.length : -1;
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
      fb.text(STEP_COL + i * STEP_COLS, PANEL_ROW + 4, noteName(step.note), PAPER);
    } else {
      fb.frame(x, STEP_BOX_Y, STEP_BOX_W, STEP_BOX_H, SHADOW);
    }
    // The editing cursor: a second frame around the box.
    if (i === view.cursor) fb.frame(x - 2, STEP_BOX_Y - 2, STEP_BOX_W + 4, STEP_BOX_H + 4, INK);
  }

  drawGenerator(fb, view);
  fb.text(1, PANEL_ROW + 8, "L/R:STEP ENTER:ON/OFF SHIFT+UP/DN:NOTE +ALT:OCTAVE BKSP:CLEAR", SHADOW);
  fb.text(1, PANEL_ROW + 9, "N:SETTING ,/.:CHANGE (SHIFT = BIG STEP) R:RANDOM", SHADOW);
}

/** Tracks over a bar ruler, and below them the room kept for the step sequencer. Still empty: no clips yet. */
export function drawArrangement(fb: Framebuffer, view: ArrangementView): void {
  fb.clear(PAPER);

  fb.text(0, HEADER_ROW, " DAWDAW  ARRANGEMENT ", PAPER, INK);
  fb.rect(21 * CELL_W, HEADER_ROW * CELL_H, SCREEN_W - 21 * CELL_W, CELL_H, INK);
  const hint = "TAB:SAMPLE UP/DN:TRACK SPC:PLAY ?:HELP ";
  fb.text(COLS - hint.length, HEADER_ROW, hint, PAPER, INK);

  // Ruler: a bar number at the start of every bar.
  for (let bar = 0; bar < BARS; bar++) {
    fb.text(NAME_COLS + Math.floor((bar * BAR_W) / CELL_W), RULER_ROW, String(bar + 1), INK);
  }

  // Tracks.
  const gridTop = FIRST_TRACK_ROW * CELL_H;
  const gridHeight = TRACK_COUNT * TRACK_ROWS * CELL_H;
  for (let t = 0; t < TRACK_COUNT; t++) {
    const row = FIRST_TRACK_ROW + t * TRACK_ROWS;
    const y = row * CELL_H;
    const selected = t === view.track;

    fb.text(0, row, ` ${t + 1} ${view.names[t] ?? "EMPTY"}`.slice(0, NAME_COLS - 1).padEnd(NAME_COLS), selected ? PAPER : INK, selected ? INK : PAPER);
    fb.dottedH(0, y + TRACK_ROWS * CELL_H - 1, SCREEN_W, GRID);
    if (selected) fb.dither(TIMELINE_X, y, SCREEN_W - TIMELINE_X, TRACK_ROWS * CELL_H - 1, GRID);
  }
  for (let bar = 0; bar <= BARS; bar++) {
    const x = Math.min(SCREEN_W - 1, TIMELINE_X + bar * BAR_W);
    fb.dottedV(x, gridTop, gridHeight, bar % 4 === 0 ? SHADOW : GRID);
  }

  drawSequencer(fb, view);

  drawStatusBar(fb, view.transport);
}
