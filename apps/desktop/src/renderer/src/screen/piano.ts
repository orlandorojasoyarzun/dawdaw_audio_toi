import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, INK, PAPER, SHADOW } from "./theme.ts";

/** The note the home key A plays when the octave has not been moved: middle C. */
export const MIDDLE_C = 60;

// Computer keyboard as a piano, Ableton style: the home row is the white keys,
// the row above is the black keys. A is the lowest C of the keyboard.
export const PIANO_KEYS = new Map<string, number>([
  ["KeyA", 0], // C
  ["KeyW", 1], // C#
  ["KeyS", 2], // D
  ["KeyE", 3], // D#
  ["KeyD", 4], // E
  ["KeyF", 5], // F
  ["KeyT", 6], // F#
  ["KeyG", 7], // G
  ["KeyY", 8], // G#
  ["KeyH", 9], // A
  ["KeyU", 10], // A#
  ["KeyJ", 11], // B
  ["KeyK", 12], // C
]);

// Only the notes the computer keys reach are drawn: a C up to the next C, eight white keys.
const WHITE_KEYS = 8;
const WHITE_W = 56;
const WHITE_H = 120;
const BLACK_W = 32;
const BLACK_H = 72;
const KEYS_X = 96;
const KEYS_Y = 96;
const BOX = { x: 56, y: 64, w: 536, h: 216 };

const WHITE_SEMITONES = [0, 2, 4, 5, 7, 9, 11];
// The white keys of an octave (by position) that have a black key to their right, and its semitone.
const BLACK_AFTER = new Map<number, number>([[0, 1], [1, 3], [3, 6], [4, 8], [5, 10]]);
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** The lowest note the keyboard can start on and the highest, in steps of an octave: the notes shown always stay in 0-127. */
export const PIANO_LOWEST_BASE = 12;
export const PIANO_HIGHEST_BASE = 108;

interface Key {
  note: number;
  black: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The keys of the drawn keyboard when its lowest C is `base`, black ones last so they win a click where they overlap. */
function keysOf(base: number): Key[] {
  const white: Key[] = [];
  const black: Key[] = [];
  for (let i = 0; i < WHITE_KEYS; i++) {
    const octave = Math.floor(i / 7);
    const x = KEYS_X + i * WHITE_W;
    white.push({ note: base + octave * 12 + WHITE_SEMITONES[i % 7]!, black: false, x, y: KEYS_Y, w: WHITE_W, h: WHITE_H });
    const semitone = BLACK_AFTER.get(i % 7);
    if (semitone !== undefined && i < WHITE_KEYS - 1) black.push({ note: base + octave * 12 + semitone, black: true, x: x + WHITE_W - BLACK_W / 2, y: KEYS_Y, w: BLACK_W, h: BLACK_H });
  }
  return [...white, ...black];
}

/** The note under a point of the 640x360 screen, or null when the point is not on a key. */
export function pianoKeyAt(x: number, y: number, base: number): number | null {
  const keys = keysOf(base);
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i]!;
    if (x >= key.x && x < key.x + key.w && y >= key.y && y < key.y + key.h) return key.note;
  }
  return null;
}

/** The note's name with its octave, middle C being C4. */
export function noteName(note: number): string {
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

export interface PianoView {
  /** The selected track, 0-based, and the name of its sample. */
  track: number;
  sample: string | null;
  /** The note of the lowest C of the keyboard. */
  base: number;
  /** The notes that are sounding now, from any source. */
  held: ReadonlySet<number>;
  /** Recording: armed or not, and whether the take runs on into new clips (true) or loops over what there is (false). */
  recording: boolean;
  advance: boolean;
  /** The clock, for the line under the keys. */
  playing: boolean;
  bar: number;
  beat: number;
}

// The two buttons on the title line, in screen pixels: where they are and how wide.
const REC_BUTTON = { x: 17 * CELL_W, w: 5 * CELL_W };
const MODE_BUTTON = { x: 23 * CELL_W, w: 9 * CELL_W };
const BUTTONS_Y = 72;

/** The button under a point of the screen, if any. */
export function pianoButtonAt(x: number, y: number): "rec" | "mode" | null {
  if (y < BUTTONS_Y || y >= BUTTONS_Y + CELL_H) return null;
  if (x >= REC_BUTTON.x && x < REC_BUTTON.x + REC_BUTTON.w) return "rec";
  if (x >= MODE_BUTTON.x && x < MODE_BUTTON.x + MODE_BUTTON.w) return "mode";
  return null;
}

/** A box over the screen with the keyboard the computer keys play. Any screen can draw it last. */
export function drawPiano(fb: Framebuffer, view: PianoView): void {
  fb.rect(BOX.x, BOX.y, BOX.w, BOX.h, PAPER);
  fb.frame(BOX.x, BOX.y, BOX.w, BOX.h, INK);
  fb.frame(BOX.x + 2, BOX.y + 2, BOX.w - 4, BOX.h - 4, SHADOW);

  const row = (y: number) => y / CELL_H;
  const col = (x: number) => x / CELL_W;
  fb.text(col(BOX.x) + 1, row(72), " PIANO ", PAPER, INK);
  const where = `TRACK ${view.track + 1}${view.sample ? `  ${view.sample.toUpperCase()}` : ""}`;
  fb.text(col(BOX.x + BOX.w) - where.length - 1, row(72), where, SHADOW);
  // REC lights up when armed; LOOP / ADVANCE says what a take does at the end of the clip.
  fb.text(col(REC_BUTTON.x), row(BUTTONS_Y), "[REC]", view.recording ? PAPER : INK, view.recording ? INK : undefined);
  fb.text(col(MODE_BUTTON.x), row(BUTTONS_Y), view.advance ? "[ADVANCE]" : "[LOOP]   ", INK);

  // The letter of the computer key that plays each note, for the 13 notes it reaches.
  const letters = new Map<number, string>();
  for (const [code, offset] of PIANO_KEYS) letters.set(view.base + offset, code.slice(3));

  const keys = keysOf(view.base);
  for (const key of keys) {
    if (key.black) continue;
    fb.rect(key.x, key.y, key.w, key.h, view.held.has(key.note) ? SHADOW : PAPER);
    fb.frame(key.x, key.y, key.w + 1, key.h, INK);
    const letter = letters.get(key.note);
    if (letter) fb.text(col(key.x + (key.w - CELL_W) / 2), row(KEYS_Y + WHITE_H - CELL_H), letter, view.held.has(key.note) ? PAPER : SHADOW);
    if (key.note % 12 === 0) fb.text(col(key.x), row(KEYS_Y + WHITE_H + 12), noteName(key.note), INK);
  }
  for (const key of keys) {
    if (!key.black) continue;
    fb.rect(key.x, key.y, key.w, key.h, INK);
    if (view.held.has(key.note)) fb.rect(key.x + 2, key.y + 2, key.w - 4, key.h - 4, SHADOW);
    const letter = letters.get(key.note);
    if (letter) fb.text(col(key.x + (key.w - CELL_W) / 2), row(KEYS_Y + BLACK_H - 2 * CELL_H), letter, PAPER);
  }

  const clock = `${view.playing ? (view.recording ? "RECORDING" : "PLAYING") : "STOPPED"}  ${view.bar}.${view.beat}`;
  fb.text(col(BOX.x + BOX.w) - clock.length - 2, row(BOX.y + BOX.h - CELL_H - 8), clock, view.recording && view.playing ? INK : SHADOW);
  fb.text(col(BOX.x) + 2, row(BOX.y + BOX.h - 2 * CELL_H - 8), "UP/DOWN: OCTAVE   R: REC ON/OFF   TAB: LOOP/ADVANCE", SHADOW);
  fb.text(col(BOX.x) + 2, row(BOX.y + BOX.h - CELL_H - 8), "SPACE: PLAY/STOP   P OR ESC: CLOSE", SHADOW);
}
