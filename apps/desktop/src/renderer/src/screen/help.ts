import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, INK, PAPER, SHADOW } from "./theme.ts";

type Entry = readonly [key: string, what: string];
type Section = readonly [title: string, entries: readonly Entry[]];

const KEY_WIDTH = 12;

/** The shortcut list, as two columns of sections. `mod` is the key that opens menus on this system: CMD or CTRL. */
function columns(mod: string): readonly (readonly Section[])[] {
  return [
    [
      [
        "GENERAL",
        [
          ["SPACE", "PLAY/STOP ALL"],
          ["SHIFT+SPACE", "PLAY ONE TRACK"],
          ["- / +", "TEMPO (SHIFT: 10)"],
          ["M", "METRONOME"],
          ["TAB", "NEXT SCREEN"],
          ["X", "MUTE THE TRACK"],
          ["Z", "SOLO THE TRACK"],
          ["A W S E...", "PIANO KEYS"],
          ["O", "OPEN SAMPLE"],
          ["?", "THIS HELP"],
        ],
      ],
      [
        "PROJECT",
        [
          [`${mod}+S`, "SAVE"],
          [`${mod}+SHIFT+S`, "SAVE AS"],
          [`${mod}+N`, "NEW PROJECT"],
          [`${mod}+O`, "OPEN PROJECT"],
        ],
      ],
      [
        "MIXER",
        [
          ["LEFT/RIGHT", "SELECT CHANNEL"],
          ["UP/DOWN", "VOLUME (1 DB)"],
          ["SHIFT/ALT", "6 DB / 0.1 DB"],
        ],
      ],
    ],
    [
      [
        "SAMPLE SCREEN",
        [
          ["LEFT/RIGHT", "SELECT BUTTON"],
          ["UP/DOWN", "CHANGE VALUE"],
          ["SHIFT+UP/DN", "BIG STEP"],
        ],
      ],
      [
        "ARRANGEMENT: TIMELINE",
        [
          ["LEFT/RIGHT", "SELECT BAR"],
          ["UP/DOWN", "SELECT TRACK"],
          ["ENTER", "NEW CLIP / EDIT IT"],
          [", / .", "CLIP SHORTER/LONGER"],
          ["SHIFT+L/R", "MOVE THE CLIP"],
          [`${mod}+D`, "DUPLICATE THE CLIP"],
          ["BACKSPACE", "DELETE THE CLIP"],
        ],
      ],
      [
        "ARRANGEMENT: STEPS",
        [
          ["ESC", "BACK TO TIMELINE"],
          ["LEFT/RIGHT", "SELECT STEP"],
          ["ENTER", "STEP ON/OFF"],
          ["L", "TIE: PLAY THE WHOLE SAMPLE"],
          ["SHIFT+UP/DN", "NOTE (+ALT: OCTAVE)"],
          ["BACKSPACE", "CLEAR PATTERN"],
          ["N", "NEXT SETTING"],
          [", / .", "CHANGE SETTING"],
          ["R", "RANDOM NOTES"],
        ],
      ],
    ],
  ];
}

const LEFT = 5; // text column where the box starts
const TOP = 1; // text row
const WIDTH = 70; // in text columns
const HEIGHT = 27; // in text rows

/** A box over the whole screen with every shortcut. Any screen can draw it last. */
export function drawHelp(fb: Framebuffer, mod: string): void {
  const x = LEFT * CELL_W - 4;
  const y = TOP * CELL_H - 4;
  const w = WIDTH * CELL_W + 8;
  const h = HEIGHT * CELL_H + 8;
  fb.rect(x, y, w, h, PAPER);
  fb.frame(x, y, w, h, INK);
  fb.frame(x + 2, y + 2, w - 4, h - 4, SHADOW);

  fb.text(LEFT + 1, TOP, " SHORTCUTS ", PAPER, INK);
  const close = "? OR ESC: CLOSE";
  fb.text(LEFT + WIDTH - close.length - 1, TOP, close, SHADOW);

  for (const [index, sections] of columns(mod).entries()) {
    const col = LEFT + 2 + index * 35;
    let row = TOP + 2;
    for (const [title, entries] of sections) {
      fb.text(col, row++, title, PAPER, INK);
      for (const [key, what] of entries) {
        fb.text(col, row, key, INK);
        fb.text(col + KEY_WIDTH, row, what, SHADOW);
        row++;
      }
      row++; // a blank row between sections
    }
  }
}
