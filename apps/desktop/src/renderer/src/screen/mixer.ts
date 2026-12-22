import { MAX_VOLUME_DB, MIN_VOLUME_DB, TRACK_COUNT, type Channel, type Transport } from "../../../shared/sample.ts";
import type { Framebuffer } from "./gfx.ts";
import { drawStatusBar } from "./status.ts";
import { CELL_H, CELL_W, COLS, GRID, INK, PAPER, SCREEN_W, SHADOW } from "./theme.ts";

/** One strip per track, and the master after them. */
export const STRIPS = TRACK_COUNT + 1;
export const MASTER = TRACK_COUNT;

/** What the Mixer screen needs to know. */
export interface MixerView {
  /** The selected strip, 0..TRACK_COUNT (the last one is the master). */
  selected: number;
  /** The name of the sample on each track, or null while the track is empty. */
  names: readonly (string | null)[];
  channels: readonly Channel[];
  masterDb: number;
  /** How loud each track is playing, then the master, in dB. */
  levels: readonly number[];
  transport: Transport;
}

const FIRST_COL = 4;
const STRIP_COLS = 8;
const STRIP_W = STRIP_COLS * CELL_W;
const LABEL_ROW = 2;
const FADER_TOP = 5 * CELL_H;
const FADER_H = 18 * CELL_H;
const VALUE_ROW = 24;
const MUTE_ROW = 25;
const SOLO_ROW = 26;
const METER_X = 52; // from the left of the strip
const METER_W = 7;
const SLOT_W = 10;

/** The text under a fader. */
export function volumeLabel(db: number): string {
  return db <= MIN_VOLUME_DB ? "-INF" : `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
}

/** Height of a volume on the fader, in pixels from its bottom. */
function heightOf(db: number): number {
  const fraction = (Math.min(MAX_VOLUME_DB, Math.max(MIN_VOLUME_DB, db)) - MIN_VOLUME_DB) / (MAX_VOLUME_DB - MIN_VOLUME_DB);
  return Math.round(fraction * FADER_H);
}

function drawStrip(fb: Framebuffer, index: number, view: MixerView): void {
  const master = index === MASTER;
  const channel = master ? { volumeDb: view.masterDb, muted: false, solo: false } : view.channels[index]!;
  const selected = index === view.selected;
  const col = FIRST_COL + index * STRIP_COLS;
  const x = col * CELL_W;
  const bottom = FADER_TOP + FADER_H;
  const level = heightOf(channel.volumeDb);

  if (selected) fb.dither(x, LABEL_ROW * CELL_H, STRIP_W - 2, (SOLO_ROW + 1 - LABEL_ROW) * CELL_H, GRID);

  const title = master ? "MASTER" : `TRK ${index + 1}`;
  fb.text(col, LABEL_ROW, title.padEnd(STRIP_COLS - 1).slice(0, STRIP_COLS - 1), selected ? PAPER : INK, selected ? INK : undefined);
  fb.text(col, LABEL_ROW + 1, (master ? "" : view.names[index] ?? "EMPTY").slice(0, STRIP_COLS - 1), SHADOW);

  // The 0 dB line, across the whole strip, so every fader can be read against it.
  fb.dottedH(x, bottom - heightOf(0), STRIP_W - 2, SHADOW);

  // The slot, the part of it below the fader filled in, and the fader's handle.
  const slotX = x + Math.floor((STRIP_W - SLOT_W) / 2);
  fb.frame(slotX, FADER_TOP, SLOT_W, FADER_H, SHADOW);
  fb.rect(slotX + 2, bottom - level, SLOT_W - 4, level, channel.muted ? SHADOW : INK);
  const handleY = Math.min(bottom - 8, Math.max(FADER_TOP, bottom - level - 4));
  fb.rect(slotX - 8, handleY, SLOT_W + 16, 8, INK);
  fb.rect(slotX - 8, handleY + 3, SLOT_W + 16, 2, PAPER);

  // The meter, beside the fader: what is really being heard, after the fader, the mute and the solo.
  const meter = heightOf(view.levels[index] ?? MIN_VOLUME_DB);
  fb.frame(x + METER_X, FADER_TOP, METER_W, FADER_H, SHADOW);
  fb.rect(x + METER_X + 2, bottom - meter, METER_W - 4, meter, INK);

  const value = volumeLabel(channel.volumeDb).padStart(5);
  fb.text(col + 1, VALUE_ROW, value, selected ? INK : SHADOW);
  if (!master) {
    fb.text(col + 1, MUTE_ROW, channel.muted ? "[MUTE]" : " MUTE ", channel.muted ? PAPER : SHADOW, channel.muted ? INK : undefined);
    fb.text(col + 1, SOLO_ROW, channel.solo ? "[SOLO]" : " SOLO ", channel.solo ? PAPER : SHADOW, channel.solo ? INK : undefined);
  }
}

/** The faders: one per track and the master, side by side. */
export function drawMixer(fb: Framebuffer, view: MixerView): void {
  fb.clear(PAPER);

  fb.text(0, 0, " DAWDAW  MIXER ", PAPER, INK);
  fb.rect(15 * CELL_W, 0, SCREEN_W - 15 * CELL_W, CELL_H, INK);
  const hint = "TAB:SCREEN L/R:CHANNEL UP/DN:VOLUME X:MUTE Z:SOLO ";
  fb.text(COLS - hint.length, 0, hint, PAPER, INK);

  for (let i = 0; i < STRIPS; i++) drawStrip(fb, i, view);
  // The master stands apart.
  fb.dottedV(FIRST_COL * CELL_W + MASTER * STRIP_W - 3, LABEL_ROW * CELL_H, (SOLO_ROW + 1 - LABEL_ROW) * CELL_H, SHADOW);

  fb.text(1, 28, "SHIFT+UP/DN: 6 DB   ALT+UP/DN: 0.1 DB   X: MUTE   Z: SOLO   ?: HELP", SHADOW);

  drawStatusBar(fb, view.transport);
}

/** What a point of the 640x360 screen is over on the Mixer. */
export type MixerHit = { kind: "fader" | "mute" | "solo" | "strip"; strip: number };

/** The strip a point is in, and the part of it: the fader column, a button, or the rest of the strip. */
export function mixerHit(x: number, y: number): MixerHit | null {
  const strip = Math.floor((x - FIRST_COL * CELL_W) / STRIP_W);
  if (strip < 0 || strip >= STRIPS || y < LABEL_ROW * CELL_H || y >= (SOLO_ROW + 1) * CELL_H) return null;
  const inButton = x - (FIRST_COL + strip * STRIP_COLS + 1) * CELL_W < 6 * CELL_W && x >= (FIRST_COL + strip * STRIP_COLS + 1) * CELL_W;
  if (strip !== MASTER && inButton && y >= MUTE_ROW * CELL_H && y < (MUTE_ROW + 1) * CELL_H) return { kind: "mute", strip };
  if (strip !== MASTER && inButton && y >= SOLO_ROW * CELL_H) return { kind: "solo", strip };
  // The fader column: the handle sticks out 8 px on each side of the slot, and a little above and below.
  const slotX = FIRST_COL * CELL_W + strip * STRIP_W + Math.floor((STRIP_W - SLOT_W) / 2);
  if (x >= slotX - 8 && x < slotX + SLOT_W + 8 && y >= FADER_TOP - 6 && y < FADER_TOP + FADER_H + 6) return { kind: "fader", strip };
  return { kind: "strip", strip };
}

/** The volume a pointer height stands for, in tenths of a dB. It sticks to 0 dB when it is close, so unity is easy to hit. */
export function dbAtY(y: number): number {
  const fraction = Math.min(1, Math.max(0, (FADER_TOP + FADER_H - y) / FADER_H));
  const db = Math.round((MIN_VOLUME_DB + fraction * (MAX_VOLUME_DB - MIN_VOLUME_DB)) * 10) / 10;
  return Math.abs(db) < 0.5 ? 0 : db;
}
