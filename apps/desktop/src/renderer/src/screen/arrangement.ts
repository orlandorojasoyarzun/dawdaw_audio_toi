import type { Framebuffer } from "./gfx.ts";
import { COLS, INK, PAPER, ROWS } from "./theme.ts";

/** The Arrangement screen. For now only a placeholder: the tracks and the timeline come next. */
export function drawArrangement(fb: Framebuffer): void {
  fb.clear(PAPER);
  fb.frame(0, 0, COLS * 8, ROWS * 12, INK);

  const title = "ARRANGEMENT";
  fb.text(Math.floor((COLS - title.length) / 2), 13, title, INK);

  const hint = "TAB:SAMPLE VIEW";
  fb.text(Math.floor((COLS - hint.length) / 2), 15, hint, INK);
}
