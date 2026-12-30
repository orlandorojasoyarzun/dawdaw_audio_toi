import type { LoadedSample } from "../../../shared/sample.ts";
import { ENVELOPE_FIELDS, ENVELOPE_TAB, ENV_FILTER_FIELDS, FILTER_FIELDS, FILTER_TAB, LFO_CUTOFF_OCTAVES, SLICE_FIRST_NOTE, LFO_DIVISION_BEATS, LFO_DIVISIONS, LFO_FIELDS, PARAM_TABS } from "../parameters.ts";
import type { Framebuffer } from "./gfx.ts";
import { noteName } from "./piano.ts";
import {
  type EditorView,
  MAIN,
  markerRank,
  OVERVIEW,
  PLOT,
  FILTER_TYPE_BUTTONS,
  plotCircle,
  PLOT_DB_FLOOR,
  plotDbY,
  plotX,
  TAB_ROW,
  envelopeShape,
  ADSR_PLOT,
  ADSR_TARGET_BUTTONS,
  adsrShape,
  filterGainDb,
  LFO_WINDOW_BEATS,
  LFO_WINDOW_SECONDS,
  lfoCyclesShown,
  LFO_DEST_BUTTONS,
  LFO_DIVISION_BUTTONS,
  LFO_PLOT,
  LFO_SHAPE_BUTTONS,
  LFO_SLIDER,
  LFO_SYNC_BUTTONS,
  lfoColumns,
  lfoRing,
  lfoSliderX,
  filterShape,
  WAVE_W,
  WAVE_X,
  markerX,
  SLICE_BUTTONS,
  SLICE_PLOT,
  SLICE_ROW_NUMBERS,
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

/** The volume envelope of a note over the overview, in real time: a dark line with a light edge so it reads over the waveform,
    or, `solid` off, a thin dotted line. It is only drawn: the envelope is edited on the big panel of the ENV tab. */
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
/** A filled octagon, the nearest this screen gets to a circle: `r` pixels from the middle to the edge. */
function drawDisc(fb: Framebuffer, cx: number, cy: number, r: number, shade: Shade): void {
  const cut = Math.max(1, r >> 1);
  for (let dy = -r; dy <= r; dy++) {
    const inset = Math.max(0, cut - (r - Math.abs(dy)));
    fb.rect(cx - r + inset, cy + dy, 2 * (r - inset) + 1, 1, shade);
  }
}

/** The envelope editor over the main panel of the ENV tab: the ADSR of the volume or of the filter, big, with a stretch of the
    width for each stage (see adsrShape) and the three corners to drag. */
function drawAdsrEditor(fb: Framebuffer, view: EditorView): void {
  const { x: left, w, top, bottom } = ADSR_PLOT;
  const shape = adsrShape(view);
  const { points, filter, baseline } = shape;

  for (const b of ADSR_TARGET_BUTTONS) fb.text(b.col, 2, b.label, b.filter === filter ? PAPER : INK, b.filter === filter ? INK : undefined);
  fb.text(14, 2, filter ? "FILTER ENVELOPE: HOW MANY OCTAVES IT MOVES THE CUTOFF" : "VOLUME ENVELOPE", SHADOW);

  fb.frame(left, top, w, bottom - top + 1, SHADOW);
  if (filter) {
    for (let octave = -6; octave <= 6; octave += 2) fb.dottedH(left, baseline - Math.round((octave / 8) * ((bottom - top) / 2)), w, octave === 0 ? SHADOW : GRID);
    fb.text(1, Math.floor(top / CELL_H) + 1, "+8", SHADOW);
    fb.text(1, Math.floor(baseline / CELL_H) - 1, "0", SHADOW);
    fb.text(1, Math.floor(bottom / CELL_H) - 1, "-8", SHADOW);
  } else {
    for (const level of [0.25, 0.5, 0.75]) fb.dottedH(left, Math.round(bottom - level * (bottom - top)), w, GRID);
    fb.text(1, Math.floor(top / CELL_H) + 1, "100%", SHADOW);
    fb.text(1, Math.floor(bottom / CELL_H) - 1, "0", SHADOW);
  }
  // Where each stage ends, and where the note is let go (a made-up point: the real one depends on the step).
  for (const [i, point] of [1, 2, 3].entries()) fb.dottedV(points[point]!.x, top + 1, bottom - top - 1, i === 2 ? SHADOW : GRID);

  for (const thick of [4, 2] as const) {
    for (let i = 0; i + 1 < points.length; i++) drawLine(fb, points[i]!.x, points[i]!.y, points[i + 1]!.x, points[i + 1]!.y, thick, thick === 4 ? PAPER : INK);
  }

  // The names of the stages, under each, and the corners to drag.
  const names: [string, number, number][] = [["ATTACK", points[0]!.x, points[1]!.x], ["DECAY", points[1]!.x, points[2]!.x], ["SUSTAIN", points[2]!.x, points[3]!.x], ["RELEASE", points[3]!.x, points[4]!.x]];
  for (const [name, from, to] of names) {
    const text = to - from >= name.length * CELL_W - 8 ? name : name[0]!; // the whole name when it fits, else its first letter
    fb.text(Math.max(0, Math.round(((from + to) / 2 - (text.length * CELL_W) / 2) / CELL_W)), 19, text, SHADOW);
  }
  const selected = filter ? [0, 0, 1, 1, 2][view.envField]! : [0, 1, 1, 2][view.envField]!;
  for (const [handle, point] of [1, 2, 4].entries()) {
    const { x, y } = points[point]!;
    fb.rect(x - 4, y - 4, 9, 9, INK);
    if (handle !== selected) fb.rect(x - 2, y - 2, 5, 5, PAPER);
  }
}

/** The filter envelope's five values in a row (the amount, then attack, decay, sustain, release), the one UP/DN moves inverted. */
function drawFilterEnvelopeReadout(fb: Framebuffer, view: EditorView): void {
  let col = 1;
  for (const [i, index] of ENV_FILTER_FIELDS.entries()) {
    const field = FILTER_FIELDS[index]!;
    const text = `${field.label}:${field.text(view.params)}`;
    const selected = i === view.envField;
    fb.text(col, 21, text, selected ? PAPER : INK, selected ? INK : undefined);
    col += text.length + 3;
  }
}

/** The LFO over the main panel of the LFO tab: the buttons for the destination, the shape and the speed, and the wave itself,
    two cycles from the start of a note, as tall as the amount, with a ring on its highest point that is dragged to change
    the amount (up and down) and the phase (sideways). */
function drawLfoPanel(fb: Framebuffer, view: EditorView): void {
  const { params } = view;
  const { x: left, w, top, bottom } = LFO_PLOT;
  const centre = Math.round((top + bottom) / 2);
  const half = (bottom - top) / 2;

  for (const b of LFO_DEST_BUTTONS) fb.text(b.col, 2, b.label, b.value === params.lfoDest ? PAPER : INK, b.value === params.lfoDest ? INK : undefined);
  for (const b of LFO_SHAPE_BUTTONS) fb.text(b.col, 2, b.label, b.value === params.lfoShape ? PAPER : INK, b.value === params.lfoShape ? INK : undefined);
  for (const b of LFO_SYNC_BUTTONS) fb.text(b.col, 3, b.label, b.sync === params.lfoSync ? PAPER : INK, b.sync === params.lfoSync ? INK : undefined);
  if (params.lfoSync) {
    for (const b of LFO_DIVISION_BUTTONS) fb.text(b.col, 3, b.label, b.value === params.lfoDivision ? PAPER : INK, b.value === params.lfoDivision ? INK : undefined);
  } else {
    // The rate in Hz, on a log scale from 0.05 to 20.
    fb.rect(LFO_SLIDER.x, 3 * CELL_H + 5, LFO_SLIDER.w, 2, SHADOW);
    fb.rect(lfoSliderX(params.lfoRate) - 2, 3 * CELL_H + 1, 5, 10, INK);
  }

  fb.frame(left, top, w, bottom - top + 1, SHADOW);
  fb.dottedH(left, top + 1, w, GRID);
  fb.dottedH(left, bottom - 1, w, GRID);
  fb.dottedH(left, centre, w, SHADOW);
  // The time: a line at every beat (a darker one at each bar) when the LFO follows the tempo, at every second in Hz.
  const cycles = lfoCyclesShown(params);
  const marks = params.lfoSync ? LFO_WINDOW_BEATS : LFO_WINDOW_SECONDS;
  for (let mark = 1; mark < marks; mark++) {
    fb.dottedV(left + Math.round((mark / marks) * (w - 1)), top + 1, bottom - top - 1, params.lfoSync && mark % 4 !== 0 ? GRID : SHADOW);
  }
  // A short tick under the line where each cycle starts (the phase shifts them), if there is room to tell them apart.
  if ((w - 1) / cycles >= 8) {
    for (let cycle = Math.ceil(params.lfoPhase + 1e-6); cycle < params.lfoPhase + cycles; cycle++) {
      fb.rect(left + Math.round(((cycle - params.lfoPhase) / cycles) * (w - 1)), bottom - 5, 1, 5, SHADOW);
    }
  }

  const on = params.lfoDest !== 0;
  const values = lfoColumns(params);
  const ys = values.map((value) => Math.round(centre - value * params.lfoAmount * half));
  if (on) {
    for (let i = 1; i < w; i++) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 4, PAPER);
    for (let i = 1; i < w; i++) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 2, INK);
  } else {
    for (let i = 1; i < w; i++) if (i % 6 < 3) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 2, SHADOW);
  }

  const ring = lfoRing(params);
  const active = view.lfoField === 2 || view.lfoField === 5;
  drawDisc(fb, ring.x, ring.y, active ? 6 : 5, INK);
  drawDisc(fb, ring.x, ring.y, 3, PAPER);
  if (!on) drawDisc(fb, ring.x, ring.y, 1, SHADOW);

  const span = params.lfoSync ? `${LFO_WINDOW_BEATS / 4} BARS` : `${LFO_WINDOW_SECONDS}S`;
  fb.text(1, 19, `NOTE ON   SHOWING ${span}: ${Number(cycles.toFixed(2))} CYCLES`, SHADOW);
  const cycle = params.lfoSync ? (60 / Math.max(20, view.transport.bpm)) * LFO_DIVISION_BEATS[params.lfoDivision]! : 1 / params.lfoRate;
  const length = params.lfoSync ? `${LFO_DIVISIONS[params.lfoDivision]} = ${cycle.toFixed(2)}S` : `1 CYCLE = ${cycle.toFixed(2)}S`;
  fb.text(COLS - length.length - 2, 19, length, SHADOW);
}

/** The slicer over the main panel of the SL tab: the buttons, the slice numbers, and the waveform with a line where each slice
    begins. Click on the waveform adds a point, drag moves one; the selected one is drawn thicker, with its slice shaded. */
function drawSlicePanel(fb: Framebuffer, view: EditorView): void {
  const { params, sample, sliceSel, sliceSnap, sliceSens, sliceButtonFocus } = view;
  const { top, bottom } = SLICE_PLOT;

  for (const [index, b] of SLICE_BUTTONS.entries()) {
    const label = b.id === "snap" ? `[SNAP:${sliceSnap ? `1/${sliceSnap}` : "OFF"}]`.padEnd(b.label.length) : b.label;
    const on = (b.id === "on" && params.slice) || (b.id === "snap" && sliceSnap !== 0);
    fb.text(b.col, b.row, label, on ? PAPER : INK, on ? INK : undefined);
    // The button the keyboard is on: a box around it.
    if (index === sliceButtonFocus) fb.frame(b.col * CELL_W - 2, b.row * CELL_H, b.label.length * CELL_W + 4, CELL_H, INK);
  }
  fb.text(11, 2, "GRID", SHADOW);
  fb.text(36, 3, "SENS", SHADOW);
  fb.text(45, 3, `${Math.round(sliceSens * 100)}%`.padEnd(4), INK);

  fb.frame(0, top - 1, SCREEN_W, bottom - top + 3, SHADOW);
  const points = params.slices;
  const selected = Math.min(sliceSel, points.length - 1);
  if (selected >= 0) {
    // The selected slice, lightly shaded under the waveform, from its point to the next one (the last to the end).
    const from = markerX(points[selected]!);
    const to = markerX(selected + 1 < points.length ? points[selected + 1]! : params.end);
    fb.dither(from, top, Math.max(1, to - from), bottom - top + 1, GRID);
  }
  if (sample) drawWave(fb, sample, top, bottom - top + 1);
  else fb.dottedH(WAVE_X, Math.round((top + bottom) / 2), WAVE_W, GRID);
  drawPlayheads(fb, view.playheads, top, bottom - top + 1); // where each sounding note is, passing over the slices

  // The numbers sit on the row above the waveform; one that would land on the next is left out, except the selected one.
  for (const [i, point] of points.entries()) {
    const x = markerX(point);
    const isSelected = i === selected;
    fb.invertColumn(x, top, bottom - top + 1, 2);
    if (isSelected) fb.invertColumn(x + 1, top, bottom - top + 1, 2);
    const text = String(i + 1);
    const room = i + 1 < points.length ? markerX(points[i + 1]!) - x : Number.POSITIVE_INFINITY;
    if (isSelected || room >= (text.length + 1) * CELL_W) {
      fb.text(Math.min(COLS - text.length - 1, Math.floor(x / CELL_W)), SLICE_ROW_NUMBERS, text, isSelected ? PAPER : INK, isSelected ? INK : undefined);
    }
  }
  if (points.length === 0) {
    const hint = " NO SLICES: CLICK THE WAVE, PRESS ENTER, OR USE GRID / TRAN ";
    fb.text(Math.floor((COLS - hint.length) / 2), 10, hint, INK, PAPER);
  }
  fb.text(1, 19, params.slice ? "SLICER ON: C4 PLAYS SLICE 1, C#4 SLICE 2..." : "SLICER OFF: NOTES PLAY THE WHOLE SAMPLE", SHADOW);
}

/** The line under the SL tab: the selected slice, where it begins and the note that plays it. */
function drawSliceReadout(fb: Framebuffer, view: EditorView): void {
  const { params, sample, sliceSel } = view;
  const count = params.slices.length;
  if (count === 0) {
    fb.text(1, 21, "SLICES: NONE", INK);
  } else {
    const index = Math.min(sliceSel, count - 1);
    const at = params.slices[index]!;
    const seconds = sample ? `${(at * sample.seconds).toFixed(3)}S` : "--";
    fb.text(1, 21, `SLICES:${count}  SEL:${index + 1}  AT ${at.toFixed(4)} = ${seconds}  NOTE ${noteName(SLICE_FIRST_NOTE + index)}`, INK);
  }
  const hint = view.sliceButtonFocus >= 0 ? "N/B:NEXT ENTER:PRESS" : "N/B:NEXT UP/DN:MOVE ENTER:ADD";
  fb.text(COLS - hint.length - 1, 21, hint, INK);
}

/** The six LFO values in a row, the one UP/DN moves inverted. */
function drawLfoReadout(fb: Framebuffer, view: EditorView): void {
  let col = 1;
  for (const [i, field] of LFO_FIELDS.entries()) {
    const text = `${field.label}:${field.text(view.params)}`;
    const selected = i === view.lfoField;
    fb.text(col, 21, text, selected ? PAPER : INK, selected ? INK : undefined);
    col += text.length + 3;
  }
}

/** The filter as Ableton draws it, over the main panel of the FLT tab: frequency across on a log scale, gain up in dB, the
    curve of what the filter lets through and the ring at its cutoff. Low pass falls to the right, high pass to the left,
    band pass is a peak. The four buttons above pick the type. */
function drawFilterPlot(fb: Framebuffer, view: EditorView): void {
  const { params } = view;
  const { x: left, w, top, bottom } = PLOT;

  // The grid: a line per decade (100, 1K, 10K) darker than the ones between; every 12 dB across, 0 dB darker.
  for (const decade of [10, 100, 1000, 10000]) {
    for (let m = 1; m < 10; m++) {
      const hz = decade * m;
      if (hz < 20 || hz > 20000) continue;
      fb.dottedV(plotX(hz), top, bottom - top + 1, m === 1 ? SHADOW : GRID);
    }
  }
  for (let db = -36; db <= 24; db += 12) fb.dottedH(left, plotDbY(db), w, db === 0 ? SHADOW : GRID);
  fb.frame(left, top, w, bottom - top + 1, SHADOW);
  for (const [hz, label] of [[20, "20"], [100, "100"], [1000, "1K"], [10000, "10K"]] as const) {
    fb.text(Math.max(0, Math.round((plotX(hz) - (label.length * CELL_W) / 2) / CELL_W)), 19, label, SHADOW);
  }
  fb.text(1, Math.floor(plotDbY(0) / CELL_H) - 1, "0DB", SHADOW);

  const on = params.filter !== 0;

  // With the LFO on the cutoff the curve slides to and fro: its two ends are drawn as thin dotted curves, so it is clear how far
  // the sweep goes. (The notes that sound show where it is right now: see the live cutoff below.)
  if (params.lfoDest === 1 && params.lfoAmount > 0) {
    const octaves = LFO_CUTOFF_OCTAVES * params.lfoAmount;
    const low = Math.max(20, params.cutoff / 2 ** octaves);
    const high = Math.min(20000, params.cutoff * 2 ** octaves);
    if (on) {
      for (const edge of [low, high]) {
        let previous = 0;
        for (let i = 0; i < w; i++) {
          const db = filterGainDb(params.filter, edge, params.resonance, 20 * 1000 ** (i / (w - 1)));
          const y = plotDbY(db);
          if (i > 0 && db > PLOT_DB_FLOOR && i % 8 < 5) drawLine(fb, left + i - 1, previous, left + i, y, 1, SHADOW);
          previous = y;
        }
      }
    }
  }

  // The curve, a column at a time. Off, it is the flat line at 0 dB. All the light edges go first, then the dark line over
  // them, or each piece would wipe out the end of the one before.
  const ys: number[] = [];
  const visible: boolean[] = []; // where the curve is below the bottom of the plot it just leaves it, as in Ableton
  for (let i = 0; i < w; i++) {
    const db = on ? filterGainDb(params.filter, params.cutoff, params.resonance, 20 * 1000 ** (i / (w - 1))) : 0;
    ys.push(plotDbY(db));
    visible.push(db > PLOT_DB_FLOOR);
  }
  if (on) {
    for (let i = 1; i < w; i++) if (visible[i - 1] && visible[i]) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 4, PAPER);
    for (let i = 1; i < w; i++) if (visible[i - 1] && visible[i]) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 2, INK);
  } else {
    for (let i = 1; i < w; i++) if (i % 6 < 3) drawLine(fb, left + i - 1, ys[i - 1]!, left + i, ys[i]!, 2, SHADOW);
  }

  // The notes that sound: the curve and a dot where each one's filter is right now, moving with the envelope and the LFO.
  if (on) {
    for (const hz of view.liveCutoffs) {
      let previous = 0;
      for (let i = 0; i < w; i++) {
        const db = filterGainDb(params.filter, hz, params.resonance, 20 * 1000 ** (i / (w - 1)));
        const y = plotDbY(db);
        if (i > 0 && db > PLOT_DB_FLOOR) drawLine(fb, left + i - 1, previous, left + i, y, 1, INK);
        previous = y;
      }
      drawDisc(fb, plotX(hz), plotDbY(filterGainDb(params.filter, hz, params.resonance, hz)), 4, INK);
    }
  }

  // The ring at the cutoff, thicker while the keyboard is on the cutoff or the resonance.
  const circle = plotCircle(params);
  const active = view.fltField === 1 || view.fltField === 2;
  drawDisc(fb, circle.x, circle.y, active ? 6 : 5, INK);
  drawDisc(fb, circle.x, circle.y, 3, PAPER);
  if (!on) drawDisc(fb, circle.x, circle.y, 1, SHADOW);

  for (const button of FILTER_TYPE_BUTTONS) {
    const selected = button.type === params.filter;
    fb.text(button.col, 2, button.label, selected ? PAPER : INK, selected ? INK : undefined);
  }
}

/** The filter's cutoff over the overview, as a curve in the cutoff's own scale (see filterShape). On the FLT tab it is the
    solid one with its corners to drag (`handles`); from the other tabs it is a solid line without them, or only a dotted line. */
function drawFilterCurve(fb: Framebuffer, view: EditorView, solid: boolean, handles = true): void {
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
  if (!handles) return;
  const selected = FILTER_FIELDS[view.fltField]!.point;
  for (const point of [1, 2, 4]) {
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
      if (!view.sample) return `${tab.name ?? tab.label} = --`;
      const seconds = value * view.sample.seconds;
      return `${tab.name ?? tab.label} = FILE ${seconds.toFixed(3)}S    FRAME ${Math.round(seconds * view.sample.sampleRate)}`;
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
    case "lfo":
    case "slice":
      return ""; // drawn field by field: see drawEnvelopeReadout, drawFilterReadout and drawLfoReadout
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

  // Rows 2-19: main waveform; on the FLT tab, the filter's plot instead
  const { y: waveY, h: waveH } = MAIN;
  if (PARAM_TABS[view.tab]!.kind === "filter") {
    drawFilterPlot(fb, view);
  } else if (PARAM_TABS[view.tab]!.kind === "lfo") {
    drawLfoPanel(fb, view);
  } else if (PARAM_TABS[view.tab]!.kind === "slice") {
    drawSlicePanel(fb, view);
  } else if (PARAM_TABS[view.tab]!.kind === "envelope") {
    drawAdsrEditor(fb, view);
  } else {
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
  if (kind === "envelope") (view.envTarget === 1 ? drawFilterEnvelopeReadout : drawEnvelopeReadout)(fb, view);
  else if (kind === "filter") drawFilterReadout(fb, view);
  else if (kind === "lfo") drawLfoReadout(fb, view);
  else if (kind === "slice") drawSliceReadout(fb, view);
  else fb.text(1, 21, readout(view), INK);
  // The filter's row is full: its hint is in the help (N picks a value, UP/DN moves it).
  const hint = kind === "envelope" ? "N:VALUE UP/DN:ADJ" : "SPC:PLAY O:OPEN <>:SEL UP/DN:ADJ";
  if (kind !== "filter" && kind !== "lfo" && kind !== "slice") fb.text(COLS - hint.length - 1, 21, hint, INK);

  // Rows 22-28: whole-sample overview
  const { y: ovY, h: ovH } = OVERVIEW;
  if (sample) {
    drawWave(fb, sample, ovY, ovH, SHADOW); // dimmer than the main one, so the envelope stands out over it
    drawMarkers(fb, view, ovY + 1, ovH - 2, false);
    // The slice points over the overview, while the slicer is on or being edited.
    if (params.slice || PARAM_TABS[view.tab]!.kind === "slice") {
      for (const point of params.slices) fb.dottedV(markerX(point), ovY + 1, ovH - 2, INK);
    }
    drawPlayheads(fb, playheads, ovY + 1, ovH - 2);
    // On the FLT tab the filter's curve is the solid one and the volume envelope the dotted; on the others, the other way round.
    if (PARAM_TABS[view.tab]!.kind === "filter") {
      drawEnvelope(fb, view, false);
      drawFilterCurve(fb, view, true);
    } else if (PARAM_TABS[view.tab]!.kind === "envelope" && view.envTarget === 1) {
      drawEnvelope(fb, view, false);
      drawFilterCurve(fb, view, true, false);
    } else {
      drawEnvelope(fb, view);
      if (params.filter !== 0) drawFilterCurve(fb, view, false);
    }
  }
  fb.frame(0, ovY, SCREEN_W, ovH, INK);

  // Row 29: status bar
  drawStatusBar(fb, view.transport);
}
