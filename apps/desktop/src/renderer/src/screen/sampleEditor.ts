import type { LoadedSample } from "../../../shared/sample.ts";
import { ENVELOPE_FIELDS, ENVELOPE_TAB, FILTER_FIELDS, FILTER_TAB, PARAM_TABS } from "../parameters.ts";
import type { Framebuffer } from "./gfx.ts";
import {
  type EditorView,
  MAIN,
  markerRank,
  OVERVIEW,
  TAB_ROW,
  envelopeShape,
  filterShape,
  WAVE_W,
  WAVE_X,
  markerX,
  tabLabel,
  tabSpans,
  visibleMarkers,
} from "./layout.ts";
import { drawStatusBar } from "./status.ts";
import { CELL_H, CELL_W, COLS, GRID, INK, PAPER, SCREEN_W, SHADOW, type Shade } from "./theme.ts";

export type { EditorView };

/** Draws the waveform summary as one vertical bar per pixel column, spanning lowest to highest. */
function drawWave(fb: Framebuffer, sample: LoadedSample, y: number, h: number, shade: Shade = INK): void {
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
    fb.rect(WAVE_X + i, top, 1, Math.max(1, bottom - top + 1), shade);
  }
}

/** A straight line `thick` pixels wide, drawn pixel by pixel (the screen has no line primitive). `dotted` leaves gaps. */
function drawLine(fb: Framebuffer, x0: number, y0: number, x1: number, y1: number, thick: number, shade: Shade, dotted = false): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const offset = thick >> 1;
  for (let i = 0; i <= steps; i++) {
    if (dotted && Math.floor(i / 3) % 2 === 1) continue;
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    fb.rect(x - offset, y - offset, thick, thick, shade);
  }
}

/** The volume envelope of a note over the overview: a dark line with a light edge so it reads over the waveform.
    The three corners that can be dragged get a square; the one the ENV button moves is solid. */
function drawEnvelope(fb: Framebuffer, view: EditorView, solid = true): void {
  const shape = envelopeShape(view);
  if (!shape) return;
  const { points } = shape;

  if (!solid) {
    // Seen from the other tab: a thin dotted line, no handles.
    for (let i = 0; i + 1 < points.length; i++) drawLine(fb, points[i]!.x, points[i]!.y, points[i + 1]!.x, points[i + 1]!.y, 1, INK, true);
    return;
  }

  // Where the note is let go: a dotted line, because the real moment depends on the step.
  fb.dottedV(points[3]!.x, shape.top, shape.bottom - shape.top, SHADOW);
  for (const thick of [4, 2] as const) {
    for (let i = 0; i + 1 < points.length; i++) {
      drawLine(fb, points[i]!.x, points[i]!.y, points[i + 1]!.x, points[i + 1]!.y, thick, thick === 4 ? PAPER : INK);
    }
  }

  const selected = view.tab === ENVELOPE_TAB ? [0, 1, 1, 2][view.envField]! : -1;
  for (const [handle, point] of [1, 2, 4].entries()) {
    const { x, y } = points[point]!;
    fb.rect(x - 3, y - 3, 7, 7, INK);
    if (handle !== selected) fb.rect(x - 1, y - 1, 3, 3, PAPER);
  }
}

function centered(fb: Framebuffer, row: number, str: string): void {
  fb.text(Math.floor((COLS - str.length) / 2), row, str, INK);
}

/** One cursor per sounding note. `positions` are 0..1 through the sample. */
function drawPlayheads(fb: Framebuffer, positions: readonly number[], y: number, h: number): void {
  for (const position of positions) {
    fb.invertColumn(markerX(position), y, h);
  }
}

/** Dotted lines over the waveform at start/end/loop points. The selected one is wider and has a solid flag. */
function drawMarkers(fb: Framebuffer, view: EditorView, y: number, h: number, flags: boolean): void {
  // Flags are drawn in rank order, so the last one wins where two share a spot: S and E stay
  // visible over the loop points, and the selected marker is never hidden.
  const ordered = visibleMarkers(view).sort(
    (a, b) => markerRank(a.tab, view.tab) - markerRank(b.tab, view.tab),
  );

  // Inverting a column twice puts it back, so two markers on one column would erase each other.
  const inverted = new Set<number>();
  const invert = (x: number) => {
    if (inverted.has(x)) return;
    inverted.add(x);
    fb.invertColumn(x, y, h, 2);
  };

  for (const marker of ordered) {
    const selected = marker.tab === view.tab;
    const x = marker.x;
    invert(x);
    if (selected) invert(x + 1);

    if (flags) {
      const col = Math.min(COLS - 2, Math.max(1, Math.floor(x / CELL_W)));
      if (selected) fb.text(col, 2, marker.flag, PAPER, INK);
      else fb.text(col, 2, marker.flag, INK, GRID);
    }
  }
}

/** A length in beats as bars of 4: "1 BAR", "2 BARS", "0.5 BAR". */
function barsText(beats: number): string {
  const bars = Number((beats / 4).toFixed(2));
  return `${bars} ${bars === 1 ? "BAR" : "BARS"}`;
}

/** The line under the tab bar: the selected parameter in full. */
/** The filter's cutoff over the overview, as a curve in the cutoff's own scale (see filterShape). On the FLT tab it is the
    solid one with its corners; from the other tabs it is only a dotted line, drawn while the filter is on. */
function drawFilterCurve(fb: Framebuffer, view: EditorView, solid: boolean): void {
  const shape = filterShape(view);
  if (!shape) return;
  const { points } = shape;

  if (!solid) {
    for (let i = 0; i + 1 < points.length; i++) drawLine(fb, points[i]!.x, points[i]!.y, points[i + 1]!.x, points[i + 1]!.y, 1, INK, true);
    return;
  }

  fb.dottedV(points[3]!.x, shape.top, shape.bottom - shape.top, SHADOW);
  for (const thick of [4, 2] as const) {
    for (let i = 0; i + 1 < points.length; i++) {
      drawLine(fb, points[i]!.x, points[i]!.y, points[i + 1]!.x, points[i + 1]!.y, thick, thick === 4 ? PAPER : INK);
    }
  }
  const selected = FILTER_FIELDS[view.fltField]!.point;
  for (const point of [0, 1, 2, 4]) {
    const { x, y } = points[point]!;
    fb.rect(x - 3, y - 3, 7, 7, INK);
    if (point !== selected) fb.rect(x - 1, y - 1, 3, 3, PAPER);
  }
}

/** The eight filter values in a row, the one UP/DN moves inverted: the filter itself, then its own envelope. */
function drawFilterReadout(fb: Framebuffer, view: EditorView): void {
  let col = 1;
  for (const [i, field] of FILTER_FIELDS.entries()) {
    const text = `${field.label}:${field.text(view.params)}`;
    const selected = i === view.fltField;
    fb.text(col, 21, text, selected ? PAPER : INK, selected ? INK : undefined);
    col += text.length + (i === 3 ? 3 : 2); // a wider gap between the filter and its envelope
  }
}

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
    case "beats":
      return value > 0 ? `${tab.label} = ${value} = ${barsText(value)}   SPEED FOLLOWS THE TEMPO` : `${tab.label} = OFF   OWN SPEED`;
    case "switch":
      return `${tab.label} = ${value ? "ON" : "OFF"}`;
    case "envelope":
    case "filter":
      return ""; // drawn field by field: see drawEnvelopeReadout and drawFilterReadout
  }
}

/** The four envelope values in a row, the one UP/DN moves inverted. */
function drawEnvelopeReadout(fb: Framebuffer, view: EditorView): void {
  let col = 1;
  for (const [i, field] of ENVELOPE_FIELDS.entries()) {
    const value = field.read(view.params);
    const text = `${field.label} ${field.time ? `${value.toFixed(3)}S` : `${Math.round(value * 100)}%`}`;
    const selected = i === view.envField;
    fb.text(col, 21, text, selected ? PAPER : INK, selected ? INK : undefined);
    col += text.length + 2;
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
  const { y: waveY, h: waveH } = MAIN;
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
  for (const span of tabSpans()) {
    const label = tabLabel(PARAM_TABS[span.tab]!, params);
    const selected = span.tab === view.tab;
    fb.text(span.col, TAB_ROW, `[${label}]`, selected ? PAPER : INK, selected ? INK : undefined);
  }

  // Row 21: readout and key hints
  const kind = PARAM_TABS[view.tab]!.kind;
  if (kind === "envelope") drawEnvelopeReadout(fb, view);
  else if (kind === "filter") drawFilterReadout(fb, view);
  else fb.text(1, 21, readout(view), INK);
  // The filter's row is full: its hint is in the help (N picks a value, UP/DN moves it).
  const hint = kind === "envelope" ? "N:VALUE UP/DN:ADJ" : "SPC:PLAY O:OPEN <>:SEL UP/DN:ADJ";
  if (kind !== "filter") fb.text(COLS - hint.length - 1, 21, hint, INK);

  // Rows 22-28: whole-sample overview
  const { y: ovY, h: ovH } = OVERVIEW;
  if (sample) {
    drawWave(fb, sample, ovY, ovH, SHADOW); // dimmer than the main one, so the envelope stands out over it
    drawMarkers(fb, view, ovY + 1, ovH - 2, false);
    drawPlayheads(fb, playheads, ovY + 1, ovH - 2);
    // On the FLT tab the filter's curve is the solid one and the volume envelope the dotted; on the others, the other way round.
    if (PARAM_TABS[view.tab]!.kind === "filter") {
      drawEnvelope(fb, view, false);
      drawFilterCurve(fb, view, true);
    } else {
      drawEnvelope(fb, view);
      if (params.filter !== 0) drawFilterCurve(fb, view, false);
    }
  }
  fb.frame(0, ovY, SCREEN_W, ovH, INK);

  // Row 29: status bar
  drawStatusBar(fb, view.transport);
}
