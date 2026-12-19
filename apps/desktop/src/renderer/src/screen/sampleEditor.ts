import type { LoadedSample, SamplerParams } from "../../../shared/sample.ts";
import { effectiveLoop, PARAM_TABS, type ParamTab } from "../parameters.ts";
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

/** Everything the editor screen shows. The drawing code reads it and keeps nothing between frames. */
export interface EditorView {
  sample: LoadedSample | null;
  params: SamplerParams;
  /** Where each sounding note is in the sample, 0..1. */
  playheads: readonly number[];
  /** Index into PARAM_TABS of the selected button. */
  tab: number;
}

function markerX(fraction: number): number {
  return WAVE_X + Math.round(Math.min(1, Math.max(0, fraction)) * (WAVE_W - 1));
}

// The four positions that can be dragged, and the letter on each one's flag. Brackets point
// inward, so the loop reads as the region between them.
const MARKERS = [
  { tab: 0, flag: "S", at: (p: SamplerParams) => p.start },
  { tab: 1, flag: "[", at: (p: SamplerParams) => effectiveLoop(p).from },
  { tab: 2, flag: "]", at: (p: SamplerParams) => effectiveLoop(p).to },
  { tab: 3, flag: "E", at: (p: SamplerParams) => p.end },
] as const;

/** Dotted lines over the waveform at start/end/loop points. The selected one is wider and has a solid flag. */
function drawMarkers(fb: Framebuffer, view: EditorView, y: number, h: number, flags: boolean): void {
  const loopVisible = view.params.loop || view.tab === 1 || view.tab === 2;
  const shown = MARKERS.filter((m) => m.tab < 1 || m.tab > 2 || loopVisible);

  // Flags are drawn in this order, so the last one wins where two share a spot. With the loop
  // points untouched they sit exactly on S and E; S and E must stay visible, and the selected
  // marker must never be hidden.
  const rank = (tab: number) => (tab === view.tab ? 2 : tab === 0 || tab === 3 ? 1 : 0);
  const ordered = [...shown].sort((a, b) => rank(a.tab) - rank(b.tab));

  // Inverting a column twice puts it back, so two markers on one column would erase each other.
  const inverted = new Set<number>();
  const invert = (x: number) => {
    if (inverted.has(x)) return;
    inverted.add(x);
    fb.invertColumn(x, y, h, 2);
  };

  for (const marker of ordered) {
    const selected = marker.tab === view.tab;
    const x = markerX(marker.at(view.params));
    invert(x);
    if (selected) invert(x + 1);

    if (flags) {
      const col = Math.min(COLS - 2, Math.max(1, Math.floor(x / CELL_W)));
      if (selected) fb.text(col, 2, marker.flag, PAPER, INK);
      else fb.text(col, 2, marker.flag, INK, GRID);
    }
  }
}

function tabLabel(tab: ParamTab, params: SamplerParams): string {
  return tab.kind === "switch" ? `LOOP:${params.loop ? "ON" : "--"}` : tab.label;
}

/** The line under the tab bar: the selected parameter in full. */
function readout(view: EditorView): string {
  const tab = PARAM_TABS[view.tab]!;
  const value = tab.read(view.params);

  switch (tab.kind) {
    case "position": {
      if (!view.sample) return `${tab.label} = --`;
      const seconds = value * view.sample.seconds;
      return `${tab.label} = FILE ${seconds.toFixed(3)}S    FRAME ${Math.round(seconds * view.sample.sampleRate)}`;
    }
    case "semitones":
      return `${tab.label} = ${value > 0 ? "+" : ""}${value.toFixed(2)} ST`;
    case "decibels":
      return `${tab.label} = ${value > 0 ? "+" : ""}${value.toFixed(1)} DB`;
    case "switch":
      return `${tab.label} = ${value ? "ON" : "OFF"}`;
  }
}

export function drawSampleEditor(fb: Framebuffer, view: EditorView): void {
  const { sample, params, playheads } = view;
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
  if (sample) {
    drawMarkers(fb, view, waveY + 1, waveH - 2, true);
    drawPlayheads(fb, playheads, waveY + 1, waveH - 2);
  }
  fb.frame(0, waveY, SCREEN_W, waveH, INK);

  // Row 20: parameter tabs, the selected one inverted. A gap separates the positions from the rest.
  let col = 1;
  for (const [i, tab] of PARAM_TABS.entries()) {
    const label = tabLabel(tab, params);
    const selected = i === view.tab;
    fb.text(col, 20, `[${label}]`, selected ? PAPER : INK, selected ? INK : undefined);
    col += label.length + 3;
    if (i === 3) col += 2;
  }

  // Row 21: readout and key hints
  fb.text(1, 21, readout(view), INK);
  const hint = "SPC:PLAY O:OPEN <>:SEL UP/DN:ADJ";
  fb.text(COLS - hint.length - 1, 21, hint, INK);

  // Rows 22-28: whole-sample overview
  const ovY = 22 * CELL_H;
  const ovH = 7 * CELL_H;
  if (sample) {
    drawWave(fb, sample, ovY, ovH);
    drawMarkers(fb, view, ovY + 1, ovH - 2, false);
    drawPlayheads(fb, playheads, ovY + 1, ovH - 2);
  }
  fb.frame(0, ovY, SCREEN_W, ovH, INK);

  // Row 29: status bar
  // Only PLAY/STOP is real so far; the tempo and the output figures are still placeholders.
  const transport = playheads.length > 0 ? "PLAY" : "STOP";
  fb.text(0, 29, ` 124 BPM | ${transport} | KBD PIANO OCT 4 | OUT 44.1K/512 = 11.6MS`.padEnd(COLS), PAPER, INK);
  fb.text(COLS - 7, 29, "DAWDAW ", PAPER, INK);
}
