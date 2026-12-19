import type { LoadedSample } from "../../../shared/sample.ts";
import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, COLS, GRID, INK, PAPER, SCREEN_W } from "./theme.ts";

const WAVE_X = CELL_W;
const WAVE_W = SCREEN_W - 2 * CELL_W;

/** Draws the waveform summary as one vertical bar per pixel column, spanning lowest to highest. */
function drawWave(fb: Framebuffer, sample: LoadedSample, y: number, h: number): void {
  const mid = y + (h >> 1);
  const half = (h >> 1) - 5;
  fb.dottedH(WAVE_X, mid, WAVE_W, GRID);

  const slices = sample.peakMin.length;
  for (let i = 0; i < WAVE_W; i++) {
    // Each pixel column covers one or more slices; take the extremes of all of them.
    const from = Math.floor((i * slices) / WAVE_W);
    const to = Math.max(from + 1, Math.floor(((i + 1) * slices) / WAVE_W));

    let lowest = 0;
    let highest = 0;
    for (let k = from; k < to; k++) {
      lowest = Math.min(lowest, sample.peakMin[k]!);
      highest = Math.max(highest, sample.peakMax[k]!);
    }

    const top = mid - Math.round((highest / 127) * half);
    const bottom = mid - Math.round((lowest / 127) * half);
    fb.rect(WAVE_X + i, top, 1, Math.max(1, bottom - top + 1), INK);
  }
}

function centered(fb: Framebuffer, row: number, str: string): void {
  fb.text(Math.floor((COLS - str.length) / 2), row, str, INK);
}

/** One cursor per sounding note. `positions` are 0..1 through the sample. */
function drawPlayheads(fb: Framebuffer, positions: readonly number[], y: number, h: number): void {
  for (const position of positions) {
    const x = WAVE_X + Math.round(Math.min(1, Math.max(0, position)) * (WAVE_W - 1));
    fb.invertColumn(x, y, h);
  }
}

export function drawSampleEditor(
  fb: Framebuffer,
  sample: LoadedSample | null,
  playheads: readonly number[] = [],
): void {
  fb.clear(PAPER);

  // Row 0: title bar
  const title = sample
    ? ` CLIP: ${sample.name.toUpperCase().slice(0, 34)}   ${sample.seconds.toFixed(2)}S   ` +
      `${(sample.sampleRate / 1000).toFixed(1)}K ${sample.channels === 1 ? "MONO" : `${sample.channels}CH`}`
    : " CLIP: --";
  fb.text(0, 0, title.padEnd(COLS), PAPER, INK);
  fb.text(COLS - 5, 0, "[X1] ", PAPER, INK);

  // Row 1: time ruler, a tick every 10 cells
  for (let col = 1; col < COLS - 8; col += 10) {
    fb.rect(col * CELL_W, CELL_H, 1, CELL_H, INK);
    if (sample) {
      const seconds = (((col - 1) * CELL_W) / WAVE_W) * sample.seconds;
      fb.text(col + 1, 1, `${seconds.toFixed(2)}S`, INK);
    }
  }

  // Rows 2-19: main waveform
  const waveY = 2 * CELL_H;
  const waveH = 18 * CELL_H;
  for (let col = 1; col < COLS - 8; col += 10) fb.dottedV(col * CELL_W, waveY + 1, waveH - 2, GRID);
  if (sample) {
    drawWave(fb, sample, waveY, waveH);
  } else {
    fb.dottedH(WAVE_X, waveY + (waveH >> 1), WAVE_W, GRID);
    centered(fb, 8, "NO SAMPLE LOADED");
    centered(fb, 10, "PRESS O TO OPEN A FILE");
  }
  if (sample) drawPlayheads(fb, playheads, waveY + 1, waveH - 2);
  fb.frame(0, waveY, SCREEN_W, waveH, INK);
  fb.text(0, 2, "S", PAPER, INK);
  fb.text(COLS - 1, 2, "E", PAPER, INK);

  // Row 20: parameter tabs, the selected one inverted
  const tabs = ["START", "LOOP-S", "LOOP-E", "END", "", "TUNE", "GAIN", "LOOP"];
  let col = 1;
  for (const [i, name] of tabs.entries()) {
    if (name === "") {
      col += 2;
      continue;
    }
    fb.text(col, 20, `[${name}]`, i === 0 ? PAPER : INK, i === 0 ? INK : undefined);
    col += name.length + 3;
  }

  // Row 21: readout and key hints
  fb.text(1, 21, "START = FILE 0.000S    FRAME 0", INK);
  fb.text(COLS - 17, 21, "A-K:PLAY   O:OPEN", INK);

  // Rows 22-28: whole-sample overview
  const ovY = 22 * CELL_H;
  const ovH = 7 * CELL_H;
  if (sample) {
    drawWave(fb, sample, ovY, ovH);
    drawPlayheads(fb, playheads, ovY + 1, ovH - 2);
  }
  fb.frame(0, ovY, SCREEN_W, ovH, INK);

  // Row 29: status bar
  fb.text(0, 29, " 124 BPM | STOP | KBD PIANO OCT 4 | OUT 44.1K/512 = 11.6MS".padEnd(COLS), PAPER, INK);
  fb.text(COLS - 7, 29, "DAWDAW ", PAPER, INK);
}
