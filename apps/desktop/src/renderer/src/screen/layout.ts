// Where things are on the editor screen. Drawing and mouse hit-testing both read this, so a
// button or marker is clickable exactly where it is drawn. Pure data and functions, no DOM.
import type { LoadedSample, SamplerParams, Transport } from "../../../shared/sample.ts";
import { DEFAULT_PARAMS, effectiveLoop, FILTER_TAB, PARAM_TABS, type ParamTab } from "../parameters.ts";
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
  /** Index into ENVELOPE_FIELDS of the envelope value the ENV button moves. */
  envField: number;
  /** Index into FILTER_FIELDS of the filter value the FLT button moves. */
  fltField: number;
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
  if (tab.kind === "envelope") return "ENV";
  if (tab.kind === "filter") return "FLT";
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

// The envelope is drawn over the overview waveform, one note long: time 0 is the start marker, and a pixel is
// a fixed fraction of a second (the sample's length spread over the panel). The note is held for half of
// start..end (or until the decay is over), then released: that "note off" is only where the drawing lets go.
const ENV_MARGIN = 5;

export interface EnvelopeShape {
  /** The corners, in pixels: start, attack peak, end of decay, note off, end of release. */
  points: { x: number; y: number }[];
  /** Pixels at the top (level 1) and bottom (level 0) of the panel. */
  top: number;
  bottom: number;
  /** x of time 0, pixels per second, and the time of the "note off". */
  x0: number;
  perSecond: number;
  offTime: number;
}

export function envelopeShape(view: EditorView): EnvelopeShape | null {
  if (!view.sample) return null;
  const p = view.params;
  const top = OVERVIEW.y + ENV_MARGIN;
  const bottom = OVERVIEW.y + OVERVIEW.h - ENV_MARGIN;
  const x0 = markerX(p.start);
  const perSecond = (WAVE_W - 1) / view.sample.seconds;
  const offTime = Math.max(p.attack + p.decay, 0.5 * (p.end - p.start) * view.sample.seconds);
  const at = (seconds: number) => Math.min(WAVE_X + WAVE_W - 1, Math.round(x0 + seconds * perSecond));
  const level = (value: number) => Math.round(bottom - value * (bottom - top));
  return {
    points: [
      { x: x0, y: bottom },
      { x: at(p.attack), y: top },
      { x: at(p.attack + p.decay), y: level(p.sustain) },
      { x: at(offTime), y: level(p.sustain) },
      { x: at(offTime + p.release), y: bottom },
    ],
    top,
    bottom,
    x0,
    perSecond,
    offTime,
  };
}

// The filter's own envelope is drawn over the same panel and time axis, but its height is the cutoff: a log scale from
// 20 Hz to 20 kHz (a pixel is a fraction of an octave, as the ear hears pitch). It starts at the cutoff, rises or falls by
// `filterAmount` octaves while its attack lasts, settles at `filterSustain` of that, and returns to the cutoff on release.
const FILTER_OCTAVES = Math.log2(20000 / 20);

export interface FilterShape {
  /** The corners, in pixels: the cutoff at the start, the attack peak, the end of the decay, note off, the end of the release. */
  points: { x: number; y: number }[];
  top: number;
  bottom: number;
  x0: number;
  perSecond: number;
  offTime: number;
}

/** The height of a cutoff in Hz, in pixels. */
function cutoffY(hz: number, top: number, bottom: number): number {
  const fraction = Math.min(1, Math.max(0, Math.log2(Math.max(20, hz) / 20) / FILTER_OCTAVES));
  return Math.round(bottom - fraction * (bottom - top));
}

export function filterShape(view: EditorView): FilterShape | null {
  if (!view.sample) return null;
  const p = view.params;
  const top = OVERVIEW.y + ENV_MARGIN;
  const bottom = OVERVIEW.y + OVERVIEW.h - ENV_MARGIN;
  const x0 = markerX(p.start);
  const perSecond = (WAVE_W - 1) / view.sample.seconds;
  const offTime = Math.max(p.filterAttack + p.filterDecay, 0.5 * (p.end - p.start) * view.sample.seconds);
  const at = (seconds: number) => Math.min(WAVE_X + WAVE_W - 1, Math.round(x0 + seconds * perSecond));
  const y = (octaves: number) => cutoffY(p.cutoff * 2 ** octaves, top, bottom);
  const held = y(p.filterAmount * p.filterSustain);
  return {
    points: [
      { x: x0, y: y(0) },
      { x: at(p.filterAttack), y: y(p.filterAmount) },
      { x: at(p.filterAttack + p.filterDecay), y: held },
      { x: at(offTime), y: held },
      { x: at(offTime + p.filterRelease), y: y(0) },
    ],
    top,
    bottom,
    x0,
    perSecond,
    offTime,
  };
}

/** The envelope values a drag of one handle sets, from the pointer position (in screen pixels).
    Handle 0 is the attack peak, 1 the end of the decay (its height is the sustain), 2 the end of the release. */
export function envelopeFromPointer(view: EditorView, handle: number, x: number, y: number): { name: string; value: number }[] {
  const shape = envelopeShape(view);
  if (!shape) return [];
  const seconds = (px: number) => Math.round(((px - shape.x0) / shape.perSecond) * 1000) / 1000;
  const p = view.params;
  switch (handle) {
    case 0:
      return [{ name: "attack", value: Math.max(0.001, seconds(x)) }];
    case 1:
      return [
        { name: "decay", value: Math.max(0, Math.round((seconds(x) - p.attack) * 1000) / 1000) },
        { name: "sustain", value: Math.round(Math.min(1, Math.max(0, (shape.bottom - y) / (shape.bottom - shape.top))) * 1000) / 1000 },
      ];
    default:
      return [{ name: "release", value: Math.max(0.005, Math.round((seconds(x) - shape.offTime) * 1000) / 1000) }];
  }
}

export type Hit =
  /** `other` is a second handle sitting on the same spot (attack and decay overlap while the decay is 0). */
  | { kind: "envelope"; handle: number; other?: number }
  | { kind: "tab"; tab: number }
  | { kind: "marker"; tab: number }
  | { kind: "transport" };

/** How close, in screen pixels, the pointer must be to a marker's line to grab it. */
const GRAB_DISTANCE = 4;
/** The same for an envelope handle, in pixels each way. */
const HANDLE_GRAB = 6;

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

  // The envelope's handles come first: they sit in the overview, on top of its markers.
  const shape = inPanel(OVERVIEW) && view.tab !== FILTER_TAB ? envelopeShape(view) : null; // the filter's curve has its own handles
  if (shape) {
    let nearest: { handle: number; distance: number } | null = null;
    for (const [handle, point] of [1, 2, 4].entries()) {
      const distance = Math.max(Math.abs(x - shape.points[point]!.x), Math.abs(y - shape.points[point]!.y));
      if (distance <= HANDLE_GRAB && (!nearest || distance < nearest.distance)) nearest = { handle, distance };
    }
    if (nearest) {
      const spot = shape.points[[1, 2, 4][nearest.handle]!]!;
      const other = [1, 2, 4].findIndex((point, handle) => handle !== nearest.handle && Math.abs(shape.points[point]!.x - spot.x) <= 2 && Math.abs(shape.points[point]!.y - spot.y) <= 2);
      return other >= 0 ? { kind: "envelope", handle: nearest.handle, other } : { kind: "envelope", handle: nearest.handle };
    }
  }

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
