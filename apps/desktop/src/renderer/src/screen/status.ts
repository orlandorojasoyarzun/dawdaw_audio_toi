import type { Transport } from "../../../shared/sample.ts";
import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, COLS, INK, PAPER } from "./theme.ts";

export const STATUS_ROW = 29;
/** The PLAY/STOP word is a button; these are its place in the bar. */
export const TRANSPORT_COL = 13;
export const TRANSPORT_WIDTH = 4;

// A short message (SAVED..., LOADED...) that takes the place of the output figures for a moment.
let notice: string | null = null;
export function setStatusNotice(text: string | null): void {
  notice = text;
}

/** The bottom bar both screens share: tempo, the transport, the position and the metronome.
    The output figures are still a placeholder. */
export function drawStatusBar(fb: Framebuffer, transport: Transport): void {
  const bpm = transport.bpm.toFixed(1).padStart(5);
  const word = transport.playing ? "PLAY" : "STOP";
  const position = `${transport.bar}.${transport.beat}`.padStart(5);
  const click = transport.metronome ? "MET" : "---";

  // " 124.0 BPM | PLAY | ..." -- TRANSPORT_COL is where PLAY/STOP lands.
  const status = ` ${bpm} BPM | ${word} | ${position} | ${click} | ${notice?.slice(0, 38) ?? "OUT 44.1K/512 = 11.6MS"}`;
  fb.text(0, STATUS_ROW, status.padEnd(COLS), PAPER, INK);
  fb.text(COLS - 7, STATUS_ROW, "DAWDAW ", PAPER, INK);
  // PLAY/STOP is a button: underline it, so it reads as clickable.
  fb.rect(TRANSPORT_COL * CELL_W, (STATUS_ROW + 1) * CELL_H - 2, TRANSPORT_WIDTH * CELL_W, 1, PAPER);
}
