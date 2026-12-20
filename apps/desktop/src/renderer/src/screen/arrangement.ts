import { TRACK_COUNT, type Transport } from "../../../shared/sample.ts";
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

/** Tracks over a bar ruler, and below them the room kept for the step sequencer. Still empty: no clips yet. */
export function drawArrangement(fb: Framebuffer, view: ArrangementView): void {
  fb.clear(PAPER);

  fb.text(0, HEADER_ROW, " DAWDAW  ARRANGEMENT ", PAPER, INK);
  fb.rect(21 * CELL_W, HEADER_ROW * CELL_H, SCREEN_W - 21 * CELL_W, CELL_H, INK);
  const hint = "TAB:SAMPLE UP/DN:TRACK SPC:PLAY ";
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

  // Sequencer panel: only its frame and title for now.
  const panelY = PANEL_ROW * CELL_H;
  fb.rect(0, panelY, SCREEN_W, 1, INK);
  fb.text(0, PANEL_ROW, ` SEQUENCER  TRACK ${view.track + 1} `, PAPER, INK);
  fb.text(2, PANEL_ROW + 3, "(EMPTY)", SHADOW);

  drawStatusBar(fb, view.transport);
}
