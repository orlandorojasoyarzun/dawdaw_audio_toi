import type { Framebuffer } from "./gfx.ts";
import { CELL_H, CELL_W, INK, PAPER, SHADOW } from "./theme.ts";

type Entry = readonly [key: string, what: string];
type Section = readonly [title: string, entries: readonly Entry[]];

const KEY_WIDTH = 12;

/** Every page of the list, each as two columns of sections. `mod` is the key that opens menus on this system: CMD or CTRL. */
function pages(mod: string): readonly { title: string; columns: readonly (readonly Section[])[] }[] {
  return [{ title: " SHORTCUTS ", columns: keyboardColumns(mod) }, { title: " MOUSE ", columns: mouseColumns() }, { title: " SLICER (SL BUTTON, SAMPLE SCREEN) ", columns: slicerColumns() }, { title: " EXPORT ", columns: exportColumns(mod) }];
}

/** The keyboard page. */
function keyboardColumns(mod: string): readonly (readonly Section[])[] {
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
          ["P", "PIANO: PLAY + REC"],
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
          [`${mod}+E`, "EXPORT AUDIO"],
          [`${mod}+Z`, "UNDO"],
          [`${mod}+SHIFT+Z`, "REDO"],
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
          ["UP/DN+SHIFT", "VALUE / BIG STEP"],
          ["N / B", "NEXT / PREV VALUE"],
          ["V", "ENV: VOLUME / FILTER"],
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
          ["L", "TIE: WHOLE SAMPLE"],
          ["SHIFT+UP/DN", "NOTE (+ALT: OCTAVE)"],
          ["ALT+UP/DN", "VELOCITY"],
          ["BACKSPACE", "CLEAR PATTERN"],
          ["N/B , / .", "PICK / CHANGE SETTING"],
          ["R / D", "RANDOM NOTES / ORDER"],
        ],
      ],
    ],
  ];
}

/** The mouse page. */
function mouseColumns(): readonly (readonly Section[])[] {
  return [
    [
      [
        "SAMPLE SCREEN",
        [
          ["CLICK", "BUTTON / PLAY"],
          ["DRAG", "S, E, L MARKERS"],
          ["DRAG", "ENV POINTS (ENV)"],
          ["CLICK", "AMP / FLT (ENV)"],
          ["DRAG", "FILTER RING / CURVE"],
          ["CLICK", "FILTER TYPE (FLT)"],
          ["DRAG", "LFO WAVE / RATE"],
          ["CLICK", "LFO BUTTONS (LFO)"],
        ],
      ],
      [
        "MIXER",
        [
          ["DRAG", "FADER: VOLUME"],
          ["2X CLICK", "FADER: BACK TO 0 DB"],
          ["CLICK", "MUTE / SOLO / CHANNEL"],
        ],
      ],
    ],
    [
      [
        "ARRANGEMENT: TIMELINE",
        [
          ["CLICK", "TRACK AND BAR"],
          ["2X CLICK", "NEW CLIP / EDIT IT"],
          ["DRAG", "CLIP: MOVE"],
          ["DRAG EDGE", "CLIP: RESIZE"],
        ],
      ],
      [
        "ARRANGEMENT: STEPS",
        [
          ["CLICK", "STEP ON/OFF"],
          ["DRAG", "PAINT ON/OFF"],
          ["DRAG UP/DN", "VELOCITY OF A STEP"],
        ],
      ],
    ],
  ];
}

/** The export page: what the dialog of Cmd+E does. */
function exportColumns(mod: string): readonly (readonly Section[])[] {
  return [
    [
      [
        "KEYS",
        [
          [`${mod}+E`, "OPEN / CLOSE"],
          ["UP/DOWN", "SELECT A ROW"],
          ["LEFT/RIGHT", "CHANGE (+SHIFT: BIG)"],
          ["ENTER", "PICK A FILE, EXPORT"],
          ["ESC", "CLOSE / CANCEL"],
        ],
      ],
      [
        "WHILE IT RUNS",
        [
          ["", "THE SONG IS RENDERED"],
          ["", "FASTER THAN REAL TIME"],
          ["", "NO SOUND, NO PLAYING"],
        ],
      ],
    ],
    [
      [
        "OPTIONS",
        [
          ["FORMAT", "WAV, FLAC, MP3"],
          ["QUALITY", "BITS / KBPS"],
          ["RATE", "44.1K 48K 96K"],
          ["BARS", "FIRST TO LAST"],
          ["TAIL", "SECONDS AFTER THE END"],
          ["NORMALIZE", "PEAK TO -12..0 DB"],
        ],
      ],
      [
        "NOTES",
        [
          ["MP3", "CONSTANT KBPS, <=48K"],
          ["32F", "32-BIT FLOAT WAV"],
        ],
      ],
    ],
  ];
}

/** The slicer page: what the SL button of the Sample screen does. */
function slicerColumns(): readonly (readonly Section[])[] {
  return [
    [
      [
        "KEYBOARD",
        [
          ["S", "SLICER ON / OFF"],
          ["G", "GRID: 1/4 1/8 1/16"],
          ["T", "FIND THE HITS"],
          ["C", "CLEAR ALL POINTS"],
          [", / .", "TRAN SENSITIVITY"],
          ["I", "MAGNET: NEXT GRID"],
          ["N / B", "NEXT / PREV SLICE"],
          ["UP/DN", "MOVE POINT (+SHIFT)"],
          ["ENTER", "ADD A POINT"],
          ["BACKSPACE", "REMOVE THE POINT"],
        ],
      ],
    ],
    [
      [
        "MOUSE",
        [
          ["CLICK", "WAVE: ADD A POINT"],
          ["DRAG", "A POINT: MOVE IT"],
          ["2X CLICK", "A POINT: REMOVE IT"],
          ["CLICK", "THE BUTTONS"],
        ],
      ],
      [
        "PLAYING SLICES",
        [
          ["C4", "SLICE 1, OWN PITCH"],
          ["C#4, D4...", "SLICE 2, 3... (32)"],
          ["", "ENDS AT NEXT POINT"],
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
export function drawHelp(fb: Framebuffer, mod: string, page: number): void {
  const x = LEFT * CELL_W - 4;
  const y = TOP * CELL_H - 4;
  const w = WIDTH * CELL_W + 8;
  const h = HEIGHT * CELL_H + 8;
  fb.rect(x, y, w, h, PAPER);
  fb.frame(x, y, w, h, INK);
  fb.frame(x + 2, y + 2, w - 4, h - 4, SHADOW);

  const all = pages(mod);
  const current = all[page % all.length]!;
  fb.text(LEFT + 1, TOP, current.title, PAPER, INK);
  const close = `TAB: PAGE ${(page % all.length) + 1}/${all.length}   ? OR ESC: CLOSE`;
  fb.text(LEFT + WIDTH - close.length - 1, TOP, close, SHADOW);

  for (const [index, sections] of current.columns.entries()) {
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
