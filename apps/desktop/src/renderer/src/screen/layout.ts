// Where things are on the editor screen. Drawing and mouse hit-testing both read this, so a
// button or marker is clickable exactly where it is drawn. Pure data and functions, no DOM.
import type { LoadedSample, SamplerParams, Transport } from "../../../shared/sample.ts";
import { DEFAULT_PARAMS, effectiveLoop, ENVELOPE_TAB, FILTER_TAB, LFO_DIVISION_BEATS, LFO_DIVISIONS, LFO_MAX_RATE, LFO_MIN_RATE, LFO_TAB, PARAM_TABS, SLICE_TAB, type ParamTab } from "../parameters.ts";
import { STATUS_ROW, TRANSPORT_COL, TRANSPORT_WIDTH } from "./status.ts";
import { CELL_H, CELL_W, SCREEN_W } from "./theme.ts";

/** Everything the editor screen shows. The drawing code reads it and keeps nothing between frames. */
export interface EditorView {
  sample: LoadedSample | null;
  params: SamplerParams;
  /** Where each sounding note is in the sample, 0..1. */
  playheads: readonly number[];
  /** The filter's cutoff of each sounding note, in Hz, with the envelope and the LFO in it. */
  liveCutoffs: readonly number[];
  /** Index into PARAM_TABS of the selected button. */
  tab: number;
  /** The clock, for the status bar. */
  transport: Transport;
  /** Index into ENVELOPE_FIELDS of the envelope value the ENV button moves. */
  envField: number;
  /** Which envelope the ENV tab edits: 0 the volume's, 1 the filter's. */
  envTarget: number;
  /** Index into FILTER_FIELDS of the filter value the FLT button moves. */
  fltField: number;
  /** Index into LFO_FIELDS of the LFO value the LFO button moves. */
  lfoField: number;
  /** The slice the keyboard moves, 0-based (the slicer's SL tab). */
  sliceSel: number;
  /** The button of the SL tab the keyboard is on (an index into SLICE_BUTTONS), or -1 while it is on the slices. N and B walk the
      buttons first and then the slices, in one cycle. */
  sliceButtonFocus: number;
  /** The magnet of the slicer: 0 off, or 4, 8, 16 for a grid of quarters, eighths or sixteenths. */
  sliceSnap: number;
  /** How sensitive the detector of hits is, 0..1. */
  sliceSens: number;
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
  if (tab.kind === "lfo") return "LFO";
  // Three characters for the number, with no zero before the point (.25), so the whole bar leaves room for the SL button.
  if (tab.kind === "beats") return `BEATS:${(params.beats > 0 ? String(params.beats).replace(/^0\./, ".") : "--").padStart(3)}`;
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

// The filter as Ableton's Auto Filter draws it: how loud each frequency comes out, over the main panel. Frequency goes
// across on a log scale (20 Hz to 20 kHz), gain up in dB. The circle sits at the cutoff; dragging it sideways moves the
// cutoff and up or down the resonance, which is also how high the circle rides (the peak of a low or high pass).
const PLOT_DB_TOP = 27;
const PLOT_DB_BOTTOM = -48;
/** Below this the curve is out of the plot and is not drawn. */
export const PLOT_DB_FLOOR = PLOT_DB_BOTTOM + 1;
/** The gain of a low or high pass at its cutoff is Q: -3 dB with no resonance, about +26 dB with all of it. */
const RESONANCE_DB_MIN = -3.01;
const RESONANCE_DB_SPAN = 28.9;

/** Where the plot is, in pixels. The row above it holds the type buttons, the one below the frequency labels. */
export const PLOT = { x: WAVE_X, w: WAVE_W, top: MAIN.y + CELL_H + 4, bottom: MAIN.y + MAIN.h - CELL_H - 2 };

export function plotX(hz: number): number {
  return Math.round(PLOT.x + (Math.log2(hz / 20) / FILTER_OCTAVES) * (PLOT.w - 1));
}

export function plotDbY(db: number): number {
  const fraction = (PLOT_DB_TOP - db) / (PLOT_DB_TOP - PLOT_DB_BOTTOM);
  return Math.round(PLOT.top + Math.min(1, Math.max(0, fraction)) * (PLOT.bottom - PLOT.top));
}

/** The frequency under a screen x, in Hz. */
export function plotHz(x: number): number {
  return 20 * 2 ** (Math.min(1, Math.max(0, (x - PLOT.x) / (PLOT.w - 1))) * FILTER_OCTAVES);
}

/** How much of a sine of `hz` the filter lets through, in dB: the same response the engine's filter has (a two-pole
    state variable filter; `resonance` 0..1 as in the engine, Q 0.707 to about 20). Type 0 is off: flat. */
export function filterGainDb(type: number, cutoff: number, resonance: number, hz: number): number {
  if (type === 0) return 0;
  const rate = 44100;
  const fc = Math.min(Math.max(cutoff, 20), 0.45 * rate);
  // The digital filter bends the frequency axis near the top: this is the same warping.
  const w = Math.tan((Math.PI * Math.min(hz, 0.499 * rate)) / rate) / Math.tan((Math.PI * fc) / rate);
  const k = 1 / (0.7071 * 28 ** Math.min(1, Math.max(0, resonance)));
  const denominator = Math.hypot(1 - w * w, k * w);
  const gain = type === 1 ? 1 / denominator : type === 2 ? (w * w) / denominator : (k * w) / denominator; // the band pass is unity at the cutoff
  return 20 * Math.log10(Math.max(gain, 1e-6));
}

/** The circle that is dragged to set the cutoff and the resonance. */
export function plotCircle(params: SamplerParams): { x: number; y: number } {
  return { x: plotX(params.cutoff), y: plotDbY(RESONANCE_DB_MIN + params.resonance * RESONANCE_DB_SPAN) };
}

/** The cutoff and resonance a pointer at a screen position stands for. */
export function filterFromCircle(x: number, y: number): { cutoff: number; resonance: number } {
  const fraction = (y - PLOT.top) / (PLOT.bottom - PLOT.top);
  const db = PLOT_DB_TOP - Math.min(1, Math.max(0, fraction)) * (PLOT_DB_TOP - PLOT_DB_BOTTOM);
  return {
    cutoff: Math.min(20000, Math.max(20, plotHz(x))),
    resonance: Math.round(Math.min(1, Math.max(0, (db - RESONANCE_DB_MIN) / RESONANCE_DB_SPAN)) * 1000) / 1000,
  };
}

/** The four type buttons above the plot: where each is, in text cells, with the brackets. */
export const FILTER_TYPE_BUTTONS = [
  { type: 0, label: "[OFF]", col: 1 },
  { type: 1, label: "[LP]", col: 7 },
  { type: 2, label: "[HP]", col: 12 },
  { type: 3, label: "[BP]", col: 17 },
] as const;
const TYPE_BUTTON_ROW = 2;

// The envelope editor, over the main panel of the ENV tab: the ADSR of the volume or of the filter (the buttons on its first row
// pick which), drawn big. Time is not drawn to scale: every stage (attack, decay, release) gets its own stretch of the width,
// on a curve that gives a millisecond and a second the same room to be dragged, and the held part in the middle has a fixed
// width. Heights are the volume level, or, for the filter, how many octaves the cutoff is moved (up and down 8).
export const ADSR_PLOT = { x: WAVE_X, w: WAVE_W, top: MAIN.y + CELL_H + 6, bottom: MAIN.y + MAIN.h - CELL_H - 2 };
const ADSR_MARGIN = 14;
const ADSR_STAGE_W = 160;
const ADSR_HOLD_W = 100;
const ADSR_T0 = 0.004; // below this a time barely moves the handle
const ADSR_TMAX = 5;
export const ADSR_TARGET_BUTTONS = [
  { filter: false, label: "[AMP]", col: 1 },
  { filter: true, label: "[FLT]", col: 7 },
] as const;

/** The width in pixels a stage of `seconds` gets, and the other way round. */
export function adsrWidth(seconds: number): number {
  return Math.round((ADSR_STAGE_W * Math.log10(1 + seconds / ADSR_T0)) / Math.log10(1 + ADSR_TMAX / ADSR_T0));
}
export function adsrSeconds(width: number): number {
  const unit = Math.min(1, Math.max(0, width / ADSR_STAGE_W));
  return ADSR_T0 * (10 ** (unit * Math.log10(1 + ADSR_TMAX / ADSR_T0)) - 1);
}

export interface AdsrShape {
  /** The corners, in pixels: start, attack peak, end of decay, note off, end of release. */
  points: { x: number; y: number }[];
  top: number;
  bottom: number;
  /** The height of level 0 (volume), or of the cutoff itself (filter). */
  baseline: number;
  filter: boolean;
}

const MAX_FILTER_OCTAVES = 8;

/** The heights the editor uses: a level 0..1 for the volume, octaves for the filter. */
function adsrHeights(view: EditorView) {
  const { top, bottom } = ADSR_PLOT;
  const filter = view.envTarget === 1;
  const centre = Math.round((top + bottom) / 2);
  const half = (bottom - top) / 2;
  return {
    filter,
    baseline: filter ? centre : bottom,
    y: (value: number) => (filter ? Math.round(centre - (Math.min(MAX_FILTER_OCTAVES, Math.max(-MAX_FILTER_OCTAVES, value)) / MAX_FILTER_OCTAVES) * half) : Math.round(bottom - Math.min(1, Math.max(0, value)) * (bottom - top))),
    /** The value under a screen height: the inverse of y. */
    value: (py: number) => (filter ? ((centre - py) / half) * MAX_FILTER_OCTAVES : (bottom - py) / (bottom - top)),
  };
}

export function adsrShape(view: EditorView): AdsrShape {
  const p = view.params;
  const { filter, baseline, y } = adsrHeights(view);
  const attack = filter ? p.filterAttack : p.attack;
  const decay = filter ? p.filterDecay : p.decay;
  const sustain = filter ? p.filterSustain : p.sustain;
  const release = filter ? p.filterRelease : p.release;
  const peak = filter ? p.filterAmount : 1;
  const x0 = ADSR_PLOT.x + ADSR_MARGIN;
  const xPeak = x0 + adsrWidth(attack);
  const xDecay = xPeak + adsrWidth(decay);
  const xOff = xDecay + ADSR_HOLD_W;
  const held = y(peak * sustain);
  return {
    points: [
      { x: x0, y: baseline },
      { x: xPeak, y: y(peak) },
      { x: xDecay, y: held },
      { x: xOff, y: held },
      { x: xOff + adsrWidth(release), y: baseline },
    ],
    top: ADSR_PLOT.top,
    bottom: ADSR_PLOT.bottom,
    baseline,
    filter,
  };
}

/** The values a drag of one handle sets, from the pointer position (screen pixels). Handle 0 is the attack peak, 1 the end of the
    decay (its height is the sustain), 2 the end of the release. On the filter's envelope the peak's height is also the amount. */
export function adsrFromPointer(view: EditorView, handle: number, x: number, y: number): { name: string; value: number }[] {
  const shape = adsrShape(view);
  const { filter, value } = adsrHeights(view);
  const p = view.params;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const prefix = (name: string) => (filter ? `filter${name[0]!.toUpperCase()}${name.slice(1)}` : name);
  switch (handle) {
    case 0: {
      const out = [{ name: prefix("attack"), value: Math.max(0.001, round(adsrSeconds(x - shape.points[0]!.x))) }];
      if (filter) out.push({ name: "filterAmount", value: Math.min(MAX_FILTER_OCTAVES, Math.max(-MAX_FILTER_OCTAVES, Math.round(value(y) * 100) / 100)) });
      return out;
    }
    case 1: {
      const out = [{ name: prefix("decay"), value: Math.max(0, round(adsrSeconds(x - shape.points[1]!.x))) }];
      if (!filter) out.push({ name: "sustain", value: Math.min(1, Math.max(0, round(value(y)))) });
      // The filter's sustain is a share of the amount, so with no amount there is nothing to say about it.
      else if (Math.abs(p.filterAmount) >= 0.1) out.push({ name: "filterSustain", value: Math.min(1, Math.max(0, round(value(y) / p.filterAmount))) });
      return out;
    }
    default:
      return [{ name: prefix("release"), value: Math.max(0.005, round(adsrSeconds(x - shape.points[3]!.x))) }];
  }
}

// The LFO panel, over the main panel of the LFO tab: buttons for the destination and the shape on the first row, for the
// speed on the second (Hz, or the tempo and its divisions), and below them the wave itself, two cycles of it, as tall as
// the amount. Dragging the wave up and down sets the amount, and sideways slides its phase.
export const LFO_DEST_BUTTONS = [
  { value: 0, label: "[OFF]", col: 1 },
  { value: 1, label: "[CUT]", col: 7 },
  { value: 2, label: "[PITCH]", col: 13 },
  { value: 3, label: "[VOL]", col: 21 },
] as const;
export const LFO_SHAPE_BUTTONS = [
  { value: 0, label: "[SIN]", col: 29 },
  { value: 1, label: "[TRI]", col: 35 },
  { value: 2, label: "[SQR]", col: 41 },
  { value: 3, label: "[SAW+]", col: 47 },
  { value: 4, label: "[SAW-]", col: 54 },
  { value: 5, label: "[S&H]", col: 61 },
] as const;
export const LFO_SYNC_BUTTONS = [
  { sync: false, label: "[HZ]", col: 1 },
  { sync: true, label: "[SYNC]", col: 6 },
] as const;
const LFO_BUTTON_ROW = 2;
const LFO_RATE_ROW = 3;
/** Where the row of divisions (synced) or the rate slider (in Hz) starts and how long it is, in text cells. */
const LFO_RATE_COL = 14;
const LFO_RATE_COLS = 52;

/** The division buttons, side by side, brackets included. */
export const LFO_DIVISION_BUTTONS = (() => {
  let col = LFO_RATE_COL;
  return LFO_DIVISIONS.map((name, value) => {
    const label = `[${name}]`;
    const button = { value, label, col };
    col += label.length + 1;
    return button;
  });
})();

/** The wave's area, in pixels. */
export const LFO_PLOT = { x: WAVE_X, w: WAVE_W, top: MAIN.y + 3 * CELL_H + 6, bottom: MAIN.y + MAIN.h - CELL_H - 2 };
/** The stretch of time the wave is drawn over, so that its speed can be seen: 2 bars (8 beats) when it follows the tempo, 4 seconds
    when it is in Hz. A faster LFO shows more cycles in it, a slower one less than one. */
export const LFO_WINDOW_BEATS = 8;
export const LFO_WINDOW_SECONDS = 4;

/** How many cycles of the wave fit the plot. */
export function lfoCyclesShown(params: SamplerParams): number {
  return params.lfoSync ? LFO_WINDOW_BEATS / LFO_DIVISION_BEATS[params.lfoDivision]! : LFO_WINDOW_SECONDS * params.lfoRate;
}

/** The slider that sets the rate in Hz: its first pixel, its width, and where a rate sits on it (log scale). */
export const LFO_SLIDER = { x: LFO_RATE_COL * CELL_W, w: LFO_RATE_COLS * CELL_W };
export function lfoSliderX(hz: number): number {
  return Math.round(LFO_SLIDER.x + (Math.log(hz / LFO_MIN_RATE) / Math.log(LFO_MAX_RATE / LFO_MIN_RATE)) * (LFO_SLIDER.w - 1));
}
export function lfoRateAtX(x: number): number {
  const fraction = Math.min(1, Math.max(0, (x - LFO_SLIDER.x) / (LFO_SLIDER.w - 1)));
  return LFO_MIN_RATE * (LFO_MAX_RATE / LFO_MIN_RATE) ** fraction;
}

/** The wave at a point of its cycle, -1..1. Mirrors the shapes of Lfo.h; sample and hold is a made-up row of values, a new one
    per cycle, only to show what it looks like. */
export function lfoWave(shape: number, phase: number, cycle: number): number {
  switch (shape) {
    case 0:
      return Math.sin(2 * Math.PI * phase);
    case 1:
      return phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
    case 2:
      return phase < 0.5 ? 1 : -1;
    case 3:
      return 2 * phase - 1;
    case 4:
      return 1 - 2 * phase;
    default:
      return [0.8, -0.5, 1, -0.9, 0.3, -0.2][((cycle % 6) + 6) % 6]!;
  }
}

/** The wave as drawn, one value per pixel column, before the amount scales it: the window from the start of a note, shifted by the phase. */
export function lfoColumns(params: SamplerParams): number[] {
  const out: number[] = [];
  const cycles = lfoCyclesShown(params);
  for (let i = 0; i < LFO_PLOT.w; i++) {
    const position = params.lfoPhase + (cycles * i) / (LFO_PLOT.w - 1);
    out.push(lfoWave(params.lfoShape, position - Math.floor(position), Math.floor(position)));
  }
  return out;
}

/** The point of the wave that the ring sits on: the first of its highest values, at the height the amount gives it. */
export function lfoRing(params: SamplerParams): { x: number; y: number; peak: number } {
  const values = lfoColumns(params);
  let at = 0;
  for (let i = 1; i < values.length; i++) if (values[i]! > values[at]! + 1e-6) at = i;
  const centre = (LFO_PLOT.top + LFO_PLOT.bottom) / 2;
  const half = (LFO_PLOT.bottom - LFO_PLOT.top) / 2;
  return { x: LFO_PLOT.x + at, y: Math.round(centre - values[at]! * params.lfoAmount * half), peak: values[at]! };
}

/** The amount a pointer height stands for, given how high the ring's point sits on the wave when the amount is 1. */
export function lfoAmountAtY(y: number, peak: number): number {
  const centre = (LFO_PLOT.top + LFO_PLOT.bottom) / 2;
  const half = (LFO_PLOT.bottom - LFO_PLOT.top) / 2;
  return Math.round(Math.min(1, Math.max(0, (centre - y) / (half * Math.max(0.05, peak)))) * 1000) / 1000;
}

/** The filter values a drag of one handle sets, from the pointer position (in screen pixels). Handle 0 is the attack peak (its
    time is the attack, its height the amount of octaves), 1 the end of the decay (decay, and the sustain as a share of the
    amount), 2 the end of the release (release, and its height is the cutoff the curve returns to). */
export function filterFromPointer(view: EditorView, handle: number, x: number, y: number): { name: string; value: number }[] {
  const shape = filterShape(view);
  if (!shape) return [];
  const p = view.params;
  const seconds = (px: number) => (px - shape.x0) / shape.perSecond;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  // The cutoff under a screen height, as log2 of Hz: the inverse of cutoffY.
  const log2Hz = Math.log2(20) + Math.min(1, Math.max(0, (shape.bottom - y) / (shape.bottom - shape.top))) * FILTER_OCTAVES;
  switch (handle) {
    case 0:
      return [
        { name: "filterAttack", value: Math.max(0.001, round(seconds(x))) },
        { name: "filterAmount", value: Math.min(8, Math.max(-8, round(log2Hz - Math.log2(p.cutoff)))) },
      ];
    case 1: {
      const out = [{ name: "filterDecay", value: Math.max(0, round(seconds(x) - p.filterAttack)) }];
      // The sustain is a share of the amount, so with no amount there is nothing to say about it.
      if (Math.abs(p.filterAmount) >= 0.1) out.push({ name: "filterSustain", value: Math.min(1, Math.max(0, round((log2Hz - Math.log2(p.cutoff)) / p.filterAmount))) });
      return out;
    }
    default:
      return [
        { name: "filterRelease", value: Math.max(0.005, round(seconds(x) - shape.offTime)) },
        { name: "cutoff", value: Math.min(20000, Math.max(20, 2 ** log2Hz)) },
      ];
  }
}

// The SL tab: two rows of buttons over the waveform, the slice numbers on the row under them, then the waveform with the points.
export const SLICE_ROW_BUTTONS = 2;
export const SLICE_ROW_OPTIONS = 3;
export const SLICE_ROW_NUMBERS = 4;
export const SLICE_PLOT = { x: WAVE_X, w: WAVE_W, top: MAIN.y + 3 * CELL_H, bottom: MAIN.y + MAIN.h - CELL_H - 2 };
export type SliceButtonId = "on" | "grid4" | "grid8" | "grid16" | "detect" | "snap" | "clear" | "sensDown" | "sensUp";
/** The buttons of the SL tab: where each starts (in cells), the row, and the text; `snap` is drawn with its state, in a fixed width. */
export const SLICE_BUTTONS: readonly { id: SliceButtonId; row: number; col: number; label: string }[] = [
  { id: "on", row: SLICE_ROW_BUTTONS, col: 1, label: "[SLICER]" },
  { id: "grid4", row: SLICE_ROW_BUTTONS, col: 16, label: "[1/4]" },
  { id: "grid8", row: SLICE_ROW_BUTTONS, col: 22, label: "[1/8]" },
  { id: "grid16", row: SLICE_ROW_BUTTONS, col: 28, label: "[1/16]" },
  { id: "detect", row: SLICE_ROW_BUTTONS, col: 36, label: "[TRAN]" },
  { id: "snap", row: SLICE_ROW_OPTIONS, col: 1, label: "[SNAP:OFF] " },
  { id: "clear", row: SLICE_ROW_OPTIONS, col: 14, label: "[CLEAR]" },
  { id: "sensDown", row: SLICE_ROW_OPTIONS, col: 41, label: "[-]" },
  { id: "sensUp", row: SLICE_ROW_OPTIONS, col: 49, label: "[+]" },
];

/** Which slice the pointer is on: the nearest point within a few pixels, or null. */
export function slicePointAt(points: readonly number[], x: number): number | null {
  let best: { index: number; distance: number } | null = null;
  for (const [index, point] of points.entries()) {
    const distance = Math.abs(x - markerX(point));
    if (distance <= GRAB_DISTANCE && (!best || distance < best.distance)) best = { index, distance };
  }
  return best ? best.index : null;
}

export type Hit =
  /** The SL tab: a button, a point to grab (its number), or an empty spot of the waveform where a click adds one. */
  | { kind: "sliceButton"; id: SliceButtonId }
  | { kind: "slicePoint"; index: number }
  | { kind: "sliceAdd" }
  /** `other` is a second handle sitting on the same spot (attack and decay overlap while the decay is 0). */
  | { kind: "envelope"; handle: number; other?: number; filter?: boolean; top?: boolean }
  /** The ENV tab's buttons that pick which envelope is edited. */
  | { kind: "envTarget"; filter: boolean }
  /** The filter plot (FLT tab): the circle, or anywhere in it, drags the cutoff and the resonance. */
  | { kind: "cutoff" }
  | { kind: "filterType"; type: number }
  /** The LFO tab: a button (the engine's name for the value, and the value to set), the wave (drag it), or the rate slider. */
  | { kind: "lfoButton"; name: string; value: number }
  | { kind: "lfoWave" }
  | { kind: "lfoRate" }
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

  const filter = view.tab === FILTER_TAB;
  // On the ENV tab the main panel is the envelope editor: the two buttons, and the three handles.
  if (view.tab === ENVELOPE_TAB && inPanel(MAIN)) {
    if (row === 2) {
      const button = ADSR_TARGET_BUTTONS.find((b) => col >= b.col && col < b.col + b.label.length);
      return button ? { kind: "envTarget", filter: button.filter } : null;
    }
    const editor = adsrShape(view);
    let near: { handle: number; distance: number } | null = null;
    for (const [handle, point] of [1, 2, 4].entries()) {
      const distance = Math.max(Math.abs(x - editor.points[point]!.x), Math.abs(y - editor.points[point]!.y));
      if (distance <= HANDLE_GRAB && (!near || distance < near.distance)) near = { handle, distance };
    }
    if (!near) return null;
    const spot = editor.points[[1, 2, 4][near.handle]!]!;
    const other = [1, 2, 4].findIndex((point, handle) => handle !== near!.handle && Math.abs(editor.points[point]!.x - spot.x) <= 3 && Math.abs(editor.points[point]!.y - spot.y) <= 3);
    return other >= 0 ? { kind: "envelope", handle: near.handle, other, filter: editor.filter, top: true } : { kind: "envelope", handle: near.handle, filter: editor.filter, top: true };
  }
  // On the SL tab the main panel is the slicer's: its buttons, then the waveform where points are grabbed or added.
  if (view.tab === SLICE_TAB && inPanel(MAIN)) {
    if (row === SLICE_ROW_BUTTONS || row === SLICE_ROW_OPTIONS) {
      const button = SLICE_BUTTONS.find((b) => b.row === row && col >= b.col && col < b.col + b.label.length);
      return button ? { kind: "sliceButton", id: button.id } : null;
    }
    if (row < SLICE_ROW_NUMBERS || y > SLICE_PLOT.bottom + 2) return null;
    const index = slicePointAt(view.params.slices, x);
    return index !== null ? { kind: "slicePoint", index } : { kind: "sliceAdd" };
  }
  // On the LFO tab the main panel is the LFO's: its buttons, the rate slider or divisions, and the wave.
  if (view.tab === LFO_TAB && inPanel(MAIN)) {
    const within = (b: { col: number; label: string }) => col >= b.col && col < b.col + b.label.length;
    if (row === LFO_BUTTON_ROW) {
      const dest = LFO_DEST_BUTTONS.find(within);
      if (dest) return { kind: "lfoButton", name: "lfoDest", value: dest.value };
      const shape = LFO_SHAPE_BUTTONS.find(within);
      return shape ? { kind: "lfoButton", name: "lfoShape", value: shape.value } : null;
    }
    if (row === LFO_RATE_ROW) {
      const sync = LFO_SYNC_BUTTONS.find(within);
      if (sync) return { kind: "lfoButton", name: "lfoSync", value: sync.sync ? 1 : 0 };
      if (view.params.lfoSync) {
        const division = LFO_DIVISION_BUTTONS.find(within);
        return division ? { kind: "lfoButton", name: "lfoDivision", value: division.value } : null;
      }
      return x >= LFO_SLIDER.x - 4 && x <= LFO_SLIDER.x + LFO_SLIDER.w + 4 ? { kind: "lfoRate" } : null;
    }
    return y >= LFO_PLOT.top - 3 && y <= LFO_PLOT.bottom + 3 ? { kind: "lfoWave" } : null;
  }
  // On the FLT tab the main panel is the filter plot: the type buttons and the plot itself, with no markers.
  if (filter && inPanel(MAIN)) {
    if (row === TYPE_BUTTON_ROW) {
      const button = FILTER_TYPE_BUTTONS.find((b) => col >= b.col && col < b.col + b.label.length);
      return button ? { kind: "filterType", type: button.type } : null;
    }
    return y >= PLOT.top - 3 && y <= PLOT.bottom + 3 ? { kind: "cutoff" } : null;
  }

  // The envelope's handles come first: they sit in the overview, on top of its markers. On the FLT tab they are the filter's.
  const shape = inPanel(OVERVIEW) && filter ? filterShape(view) : null;
  if (shape) {
    let nearest: { handle: number; distance: number } | null = null;
    for (const [handle, point] of [1, 2, 4].entries()) {
      const distance = Math.max(Math.abs(x - shape.points[point]!.x), Math.abs(y - shape.points[point]!.y));
      if (distance <= HANDLE_GRAB && (!nearest || distance < nearest.distance)) nearest = { handle, distance };
    }
    if (nearest) {
      const spot = shape.points[[1, 2, 4][nearest.handle]!]!;
      const other = [1, 2, 4].findIndex((point, handle) => handle !== nearest.handle && Math.abs(shape.points[point]!.x - spot.x) <= 2 && Math.abs(shape.points[point]!.y - spot.y) <= 2);
      const hit = other >= 0 ? { kind: "envelope" as const, handle: nearest.handle, other } : { kind: "envelope" as const, handle: nearest.handle };
      return filter ? { ...hit, filter } : hit;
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
