// Where things are on the editor screen. Drawing and mouse hit-testing both read this, so a
// button or marker is clickable exactly where it is drawn. Pure data and functions, no DOM.
import type { LoadedSample, SamplerParams, Transport } from "../../../shared/sample.ts";
import { DEFAULT_PARAMS, effectiveLoop, PARAM_TABS, type ParamTab } from "../parameters.ts";
import { STATUS_ROW, TRANSPORT_COL, TRANSPORT_WIDTH } from "./status.ts";
import { CELL_H, CELL_W, SCREEN_W } from "./theme.ts";

/** Everything the editor screen shows. The drawing code reads it and keeps nothing between frames. */
export interface EditorView {
  sample: LoadedSample | null;
  params: SamplerParams;
  /** Where each sounding note is in the sample, 0..1. */
  playheads: readonly number[];
  /** Index into PARAM_TABS of the selected button. */
  tab: number;
  /** The clock, for the status bar. */
  transport: Transport;
}

// The waveform is drawn one pixel column per step, inside a one-cell margin on each side.
export const WAVE_X = CELL_W;
export const WAVE_W = SCREEN_W - 2 * CELL_W;

// Pixel rows of the two waveform panels (the main one and the overview below the buttons).
export const MAIN = { y: 2 * CELL_H, h: 18 * CELL_H };
export const OVERVIEW = { y: 22 * CELL_H, h: 7 * CELL_H };

export const TAB_ROW = 20;

/** x pixel of a 0..1 position in the file. */
export function markerX(fraction: number): number {
  return WAVE_X + Math.round(Math.min(1, Math.max(0, fraction)) * (WAVE_W - 1));
}

/** The 0..1 position under a screen x pixel: the inverse of markerX. */
export function xToFraction(x: number): number {
  return Math.min(1, Math.max(0, (x - WAVE_X) / (WAVE_W - 1)));
}

// The four positions that can be dragged, and the letter on each one's flag. Brackets point
// inward, so the loop reads as the region between them. `tab` is the index into PARAM_TABS.
const MARKERS = [
  { tab: 0, flag: "S", at: (p: SamplerParams) => p.start },
  { tab: 1, flag: "[", at: (p: SamplerParams) => effectiveLoop(p).from },
  { tab: 2, flag: "]", at: (p: SamplerParams) => effectiveLoop(p).to },
  { tab: 3, flag: "E", at: (p: SamplerParams) => p.end },
] as const;

export interface Marker {
  tab: number;
  flag: string;
  x: number;
}

/** The markers on screen: loop markers only while the loop is on or one of them is selected. */
export function visibleMarkers(view: EditorView): Marker[] {
  const loopVisible = view.params.loop || view.tab === 1 || view.tab === 2;
  return MARKERS.filter((m) => m.tab < 1 || m.tab > 2 || loopVisible).map((m) => ({
    tab: m.tab,
    flag: m.flag,
    x: markerX(m.at(view.params)),
  }));
}

/** Which marker wins where two share a spot: the selected one, then S and E, then the loop points.
    With the loop points untouched they sit exactly on S and E. */
export function markerRank(markerTab: number, selectedTab: number): number {
  return markerTab === selectedTab ? 2 : markerTab === 0 || markerTab === 3 ? 1 : 0;
}

export function tabLabel(tab: ParamTab, params: SamplerParams): string {
  if (tab.kind === "switch") return `LOOP:${params.loop ? "ON" : "--"}`;
  // Padded to a fixed width, like the loop button, so the buttons never move.
  if (tab.kind === "beats") return `BEATS:${(params.beats > 0 ? String(params.beats) : "--").padStart(4)}`;
  return tab.label;
}

export interface TabSpan {
  tab: number;
  col: number;
  /** In cells, brackets included. */
  width: number;
}

/** Where each button sits in the bar. A gap separates the positions from the rest.
    The width never changes with the loop state or the number of beats. */
export function tabSpans(): TabSpan[] {
  const spans: TabSpan[] = [];
  let col = 1;
  for (const [i, tab] of PARAM_TABS.entries()) {
    const width = tabLabel(tab, DEFAULT_PARAMS).length + 2;
    spans.push({ tab: i, col, width });
    col += width + 1;
    if (i === 3) col += 2;
  }
  return spans;
}

export type Hit =
  | { kind: "tab"; tab: number }
  | { kind: "marker"; tab: number }
  | { kind: "transport" };

/** How close, in screen pixels, the pointer must be to a marker's line to grab it. */
const GRAB_DISTANCE = 4;

/** What is under the pointer, given a position in screen pixels (640x360). */
export function hitTest(view: EditorView, x: number, y: number): Hit | null {
  const row = Math.floor(y / CELL_H);
  const col = Math.floor(x / CELL_W);

  if (row === TAB_ROW) {
    const span = tabSpans().find((s) => col >= s.col && col < s.col + s.width);
    return span ? { kind: "tab", tab: span.tab } : null;
  }

  if (row === STATUS_ROW) {
    return col >= TRANSPORT_COL && col < TRANSPORT_COL + TRANSPORT_WIDTH ? { kind: "transport" } : null;
  }

  const inPanel = (p: { y: number; h: number }) => y >= p.y && y < p.y + p.h;
  if (!view.sample || !(inPanel(MAIN) || inPanel(OVERVIEW))) return null;

  // The closest marker wins; where two are equally close, the one drawn on top.
  let best: { tab: number; distance: number; rank: number } | null = null;
  for (const marker of visibleMarkers(view)) {
    const distance = Math.abs(x - marker.x);
    if (distance > GRAB_DISTANCE) continue;
    const rank = markerRank(marker.tab, view.tab);
    if (!best || distance < best.distance || (distance === best.distance && rank > best.rank)) {
      best = { tab: marker.tab, distance, rank };
    }
  }
  return best ? { kind: "marker", tab: best.tab } : null;
}
