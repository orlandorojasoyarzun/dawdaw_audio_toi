import type { ExportOptions } from "../../../shared/sample.ts";
import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, GRID, INK, PAPER, SHADOW } from "./theme.ts";

export const MAX_EXPORT_BARS = 64;

/** What the dialog edits. The rows are numbered as drawn, from the top. */
export interface ExportState {
  format: "wav" | "flac" | "mp3";
  wavBits: 16 | 24 | 32;
  flacBits: 16 | 24;
  kbps: 128 | 192 | 256 | 320;
  rate: 44100 | 48000 | 96000;
  first: number; // bars, counting from 1, both included
  last: number;
  tail: number; // seconds
  normalize: boolean;
  level: number; // dB, the peak of a normalized file
  row: number; // the row the keyboard acts on
}

export const ROW_FORMAT = 0;
export const ROW_QUALITY = 1;
export const ROW_RATE = 2;
export const ROW_FIRST = 3;
export const ROW_LAST = 4;
export const ROW_TAIL = 5;
export const ROW_NORMALIZE = 6;
export const ROW_LEVEL = 7;
const ROWS = 8;
const LABELS = ["FORMAT", "QUALITY", "RATE", "FIRST BAR", "LAST BAR", "TAIL", "NORMALIZE", "PEAK"];

export function initialExport(): ExportState {
  return { format: "wav", wavBits: 24, flacBits: 24, kbps: 320, rate: 44100, first: 1, last: 4, tail: 1, normalize: false, level: -1, row: 0 };
}

/** What a click or a key can do to one row. */
export type ExportAction = { kind: "set"; row: number; value: string | number } | { kind: "step"; row: number; dir: 1 | -1; big: boolean };

interface Choice {
  label: string;
  value: string | number;
  enabled: boolean;
}

function choicesOf(state: ExportState, row: number, mp3: boolean): Choice[] | null {
  if (row === ROW_FORMAT) {
    return [
      { label: "WAV", value: "wav", enabled: true },
      { label: "FLAC", value: "flac", enabled: true },
      { label: "MP3", value: "mp3", enabled: mp3 },
    ];
  }
  if (row === ROW_QUALITY) {
    if (state.format === "wav") return [16, 24, 32].map((bits) => ({ label: bits === 32 ? "32F" : String(bits), value: bits, enabled: true }));
    if (state.format === "flac") return [16, 24].map((bits) => ({ label: String(bits), value: bits, enabled: true }));
    return [128, 192, 256, 320].map((kbps) => ({ label: `${kbps}K`, value: kbps, enabled: true }));
  }
  if (row === ROW_RATE) {
    return [
      { label: "44.1K", value: 44100, enabled: true },
      { label: "48K", value: 48000, enabled: true },
      { label: "96K", value: 96000, enabled: state.format !== "mp3" }, // mp3 stops at 48 kHz
    ];
  }
  if (row === ROW_NORMALIZE) {
    return [
      { label: "OFF", value: 0, enabled: true },
      { label: "PEAK", value: 1, enabled: true },
    ];
  }
  return null; // a number: [-] value [+]
}

function currentChoice(state: ExportState, row: number): string | number {
  if (row === ROW_FORMAT) return state.format;
  if (row === ROW_QUALITY) return state.format === "wav" ? state.wavBits : state.format === "flac" ? state.flacBits : state.kbps;
  if (row === ROW_RATE) return state.rate;
  return state.normalize ? 1 : 0;
}

/** Whether a row can be changed now: the level only counts when normalizing. */
function rowEnabled(state: ExportState, row: number): boolean {
  return row !== ROW_LEVEL || state.normalize;
}

function numberText(state: ExportState, row: number): string {
  if (row === ROW_FIRST) return String(state.first);
  if (row === ROW_LAST) return String(state.last);
  if (row === ROW_TAIL) return `${state.tail.toFixed(1)} S`;
  return `${state.level.toFixed(1)} DB`;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Applies one action to the state, in place. */
export function applyExportAction(state: ExportState, action: ExportAction, mp3: boolean): void {
  state.row = action.row;
  if (!rowEnabled(state, action.row)) return;

  if (action.kind === "step") {
    const choices = choicesOf(state, action.row, mp3);
    if (choices) {
      const usable = choices.filter((choice) => choice.enabled);
      const at = usable.findIndex((choice) => choice.value === currentChoice(state, action.row));
      const next = usable[clamp((at < 0 ? 0 : at) + action.dir, 0, usable.length - 1)];
      if (next) applyExportAction(state, { kind: "set", row: action.row, value: next.value }, mp3);
      return;
    }
    const big = action.big ? 4 : 1;
    if (action.row === ROW_FIRST) applyExportAction(state, { kind: "set", row: action.row, value: state.first + action.dir * big }, mp3);
    else if (action.row === ROW_LAST) applyExportAction(state, { kind: "set", row: action.row, value: state.last + action.dir * big }, mp3);
    else if (action.row === ROW_TAIL) applyExportAction(state, { kind: "set", row: action.row, value: state.tail + action.dir * 0.5 * big }, mp3);
    else applyExportAction(state, { kind: "set", row: action.row, value: state.level + action.dir * 0.5 * big }, mp3);
    return;
  }

  const value = action.value;
  switch (action.row) {
    case ROW_FORMAT:
      if (value === "mp3" && !mp3) return;
      state.format = value as ExportState["format"];
      if (state.format === "mp3" && state.rate === 96000) state.rate = 48000;
      break;
    case ROW_QUALITY:
      if (state.format === "wav") state.wavBits = value as 16 | 24 | 32;
      else if (state.format === "flac") state.flacBits = value as 16 | 24;
      else state.kbps = value as 128 | 192 | 256 | 320;
      break;
    case ROW_RATE:
      if (value === 96000 && state.format === "mp3") return;
      state.rate = value as ExportState["rate"];
      break;
    case ROW_FIRST:
      state.first = clamp(Math.round(Number(value)), 1, MAX_EXPORT_BARS);
      state.last = Math.max(state.last, state.first);
      break;
    case ROW_LAST:
      state.last = clamp(Math.round(Number(value)), 1, MAX_EXPORT_BARS);
      state.first = Math.min(state.first, state.last);
      break;
    case ROW_TAIL:
      state.tail = clamp(Math.round(Number(value) * 2) / 2, 0, 30);
      break;
    case ROW_NORMALIZE:
      state.normalize = value === 1;
      break;
    case ROW_LEVEL:
      state.level = clamp(Math.round(Number(value) * 2) / 2, -12, 0);
      break;
  }
}

/** The values the main process needs to start an export. */
export function exportOptions(state: ExportState): ExportOptions {
  return {
    format: state.format,
    quality: state.format === "wav" ? state.wavBits : state.format === "flac" ? state.flacBits : state.kbps,
    sampleRate: state.rate,
    firstBar: state.first,
    lastBar: state.last,
    tailSeconds: state.tail,
    normalizeDb: state.normalize ? state.level : null,
  };
}

// Where the box sits, in text cells.
const BOX_COL = 12;
const BOX_ROW = 4;
const BOX_COLS = 56;
const BOX_ROWS = 22;
const LABEL_COL = BOX_COL + 3;
const ITEMS_COL = BOX_COL + 16;
const FIRST_ROW = BOX_ROW + 3; // the text row of the first field
const SUMMARY_ROW = FIRST_ROW + ROWS + 1;
const BUTTON_ROW = SUMMARY_ROW + 2;
const BUTTON_TEXT = "[ EXPORT ]";
const BUTTON_COL = BOX_COL + 3;

interface Item {
  text: string;
  col: number;
  active: boolean;
  enabled: boolean;
  action: ExportAction | null;
}

/** Everything clickable on one row, left to right. */
function itemsOf(state: ExportState, row: number, mp3: boolean): Item[] {
  const items: Item[] = [];
  let col = ITEMS_COL;
  const add = (text: string, active: boolean, enabled: boolean, action: ExportAction | null) => {
    items.push({ text, col, active, enabled: enabled && rowEnabled(state, row), action });
    col += text.length + 1;
  };

  const choices = choicesOf(state, row, mp3);
  if (choices) {
    const now = currentChoice(state, row);
    for (const choice of choices) add(`[${choice.label}]`, choice.value === now, choice.enabled, { kind: "set", row, value: choice.value });
  } else {
    add("[-]", false, true, { kind: "step", row, dir: -1, big: false });
    add(numberText(state, row).padEnd(7), false, true, null);
    add("[+]", false, true, { kind: "step", row, dir: 1, big: false });
  }
  return items;
}

export interface ExportView {
  state: ExportState;
  /** Whether the engine has an mp3 encoder. */
  mp3: boolean;
  bpm: number;
  /** 0..1 while an export runs, null otherwise. */
  progress: number | null;
  /** The last thing that happened (an error, a cancel), shown in place of the keys. */
  message: string | null;
}

/** The seconds the chosen bars last, tail not included. */
export function exportSeconds(state: ExportState, bpm: number): number {
  return ((state.last - state.first + 1) * 4 * 60) / bpm;
}

export type ExportHit = { kind: "action"; action: ExportAction } | { kind: "export" };

/** What is under a point of the 640x360 screen: a button of a row, or the EXPORT button. */
export function exportHitAt(state: ExportState, mp3: boolean, x: number, y: number): ExportHit | null {
  const row = Math.floor(y / CELL_H);
  const col = Math.floor(x / CELL_W);
  if (row === BUTTON_ROW && col >= BUTTON_COL && col < BUTTON_COL + BUTTON_TEXT.length) return { kind: "export" };
  const index = row - FIRST_ROW;
  if (index < 0 || index >= ROWS) return null;
  for (const item of itemsOf(state, index, mp3)) {
    if (item.action && item.enabled && col >= item.col && col < item.col + item.text.length) return { kind: "action", action: item.action };
  }
  return null;
}

/** A box over the screen with the options of the export. Any screen can draw it last. */
export function drawExport(fb: Framebuffer, view: ExportView): void {
  const { state } = view;
  const x = BOX_COL * CELL_W - 4;
  const y = BOX_ROW * CELL_H - 4;
  const w = BOX_COLS * CELL_W + 8;
  const h = BOX_ROWS * CELL_H + 8;
  fb.rect(x, y, w, h, PAPER);
  fb.frame(x, y, w, h, INK);
  fb.frame(x + 2, y + 2, w - 4, h - 4, SHADOW);
  fb.text(BOX_COL + 1, BOX_ROW, " EXPORT ", PAPER, INK);
  const close = view.progress === null ? "ESC: CLOSE" : "ESC: CANCEL";
  fb.text(BOX_COL + BOX_COLS - close.length - 1, BOX_ROW, close, SHADOW);

  const running = view.progress !== null;
  for (let row = 0; row < ROWS; row++) {
    const line = FIRST_ROW + row;
    const usable = rowEnabled(state, row);
    fb.text(LABEL_COL - 2, line, state.row === row && !running ? ">" : " ", INK);
    fb.text(LABEL_COL, line, LABELS[row]!, usable ? INK : GRID);
    for (const item of itemsOf(state, row, view.mp3)) {
      const shade = !item.enabled || running ? GRID : INK;
      // The chosen option is lit, like the REC button of the piano.
      if (item.active) fb.text(item.col, line, item.text, PAPER, running ? SHADOW : INK);
      else fb.text(item.col, line, item.text, shade);
    }
  }

  const bars = state.last - state.first + 1;
  const song = exportSeconds(state, view.bpm);
  const summary = `${bars} BAR${bars === 1 ? "" : "S"} = ${song.toFixed(1)} S + ${state.tail.toFixed(1)} S TAIL`;
  fb.text(LABEL_COL, SUMMARY_ROW, summary, SHADOW);

  if (view.progress === null) {
    fb.text(BUTTON_COL, BUTTON_ROW, BUTTON_TEXT, PAPER, INK);
    fb.text(BUTTON_COL + BUTTON_TEXT.length + 2, BUTTON_ROW, view.message ?? "ENTER: PICK A FILE AND EXPORT", SHADOW);
  } else {
    // A bar of 40 cells that fills up, and the percentage.
    const barX = BUTTON_COL * CELL_W;
    const barW = 40 * CELL_W;
    fb.frame(barX, BUTTON_ROW * CELL_H + 1, barW, CELL_H - 2, INK);
    fb.rect(barX + 2, BUTTON_ROW * CELL_H + 3, Math.round((barW - 4) * view.progress), CELL_H - 6, INK);
    fb.text(BUTTON_COL + 41, BUTTON_ROW, `${Math.round(view.progress * 100)}%`.padStart(4), INK);
  }

  fb.text(LABEL_COL, BOX_ROW + BOX_ROWS - 3, "UP/DOWN: ROW   LEFT/RIGHT: VALUE (+SHIFT: BIG)", SHADOW);
  fb.text(LABEL_COL, BOX_ROW + BOX_ROWS - 2, "ENTER: EXPORT   CMD+E OR ESC: CLOSE", SHADOW);
}

export const EXPORT_ROWS = ROWS;
