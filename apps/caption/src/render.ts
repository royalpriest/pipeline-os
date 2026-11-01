import { cueAt, wrap, type Cue } from './cues.ts';

export type Position = 'top' | 'middle' | 'bottom';

export interface Style {
  position: Position;
  upper: boolean;
}

/** System fonts with a heavy weight on every desktop OS; a bundled font can come later. */
const FONT_STACK = '"Inter", "Helvetica Neue", Helvetica, Arial, "DejaVu Sans", sans-serif';
const WHITE = '#ffffff';
const ACTIVE = '#ffd60a';

/** Font size and layout scale with the frame, so 406×720 and 1080×1920 look the same. */
export function metrics(width: number, height: number) {
  const unit = Math.min(width, height);
  const size = Math.round(unit * 0.085);
  return { size, stroke: Math.max(2, Math.round(size * 0.16)), lineHeight: Math.round(size * 1.18), maxWidth: width * 0.86 };
}

/** Vertical centre of the caption block. "bottom" sits above the platform UI (titles, buttons). */
export function anchorY(height: number, position: Position): number {
  return position === 'top' ? height * 0.2 : position === 'middle' ? height * 0.5 : height * 0.72;
}

/** Draws the caption for time t onto a context that already holds the video frame. */
export function drawCaption(
  ctx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  cues: Cue[],
  t: number,
  style: Style,
): void {
  const at = cueAt(cues, t);
  if (!at) return;
  const m = metrics(width, height);
  ctx.font = `900 ${m.size}px ${FONT_STACK}`;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const words = at.cue.words.map((w) => (style.upper ? w.text.toUpperCase() : w.text));
  const lines = wrap(words, m.maxWidth, (s) => ctx.measureText(s).width);
  const space = ctx.measureText(' ').width;
  let y = anchorY(height, style.position) - ((lines.length - 1) * m.lineHeight) / 2;
  let index = 0;

  for (const line of lines) {
    const lineWidth = ctx.measureText(line.join(' ')).width;
    let x = (width - lineWidth) / 2;
    for (const word of line) {
      const w = ctx.measureText(word).width;
      ctx.lineWidth = m.stroke;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
      ctx.strokeText(word, x, y);
      ctx.fillStyle = index === at.word ? ACTIVE : WHITE;
      ctx.fillText(word, x, y);
      x += w + space;
      index++;
    }
    y += m.lineHeight;
  }
}
