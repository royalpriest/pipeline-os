export type Aspect = '9:16' | '1:1' | '16:9';
export type Fit = 'cover' | 'contain';

export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  left: number;
  top: number;
}

/** Platform sizes: 1080×1920 for Shorts/Reels/TikTok, 1080×1080, 1920×1080. */
export const TARGET: Record<Aspect, Size> = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '16:9': { width: 1920, height: 1080 },
};

const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);
/** Encoders need even sizes; rounding down never enlarges the picture. */
const evenDown = (x: number) => Math.max(2, Math.floor(x / 2) * 2);

/** The largest centred rectangle of the target shape inside the source frame. */
export function centreCrop(src: Size, aspect: Aspect): Rect {
  const t = TARGET[aspect];
  const want = t.width / t.height;
  const have = src.width / src.height;
  const width = have > want ? even(src.height * want) : src.width;
  const height = have > want ? src.height : even(src.width / want);
  return { left: Math.floor((src.width - width) / 2), top: Math.floor((src.height - height) / 2), width, height };
}

/**
 * Output frame for a clip: the platform size, scaled down (never up) so the
 * picture isn't enlarged beyond the source's own pixels.
 *  - cover: the centre crop fills the frame.
 *  - contain: the whole source frame fits inside, with bars.
 */
export function frameFor(src: Size, aspect: Aspect, fit: Fit): { crop?: Rect; size: Size } {
  const t = TARGET[aspect];
  if (fit === 'cover') {
    const crop = centreCrop(src, aspect);
    const isFull = crop.width === src.width && crop.height === src.height;
    // Smaller than the platform size: keep the crop's own pixels, 1:1.
    const size = crop.width < t.width ? { width: evenDown(crop.width), height: evenDown(crop.height) } : { width: t.width, height: t.height };
    return { ...(!isFull && { crop }), size };
  }
  // contain: the content is scaled by c to fit; if c > 1 that would be upscaling, so shrink the frame instead.
  const c = Math.min(t.width / src.width, t.height / src.height);
  const k = Math.min(1, 1 / c);
  return { size: { width: even(t.width * k), height: even(t.height * k) } };
}

/** Highlight times plus padding, kept inside the video. */
export function clipRange(start: number, end: number, pad: number, duration: number): { start: number; end: number } {
  const s = Math.max(0, Math.min(start, end) - pad);
  const e = Math.min(duration, Math.max(start, end) + pad);
  if (e - s <= 0) throw new Error(`highlight ${start}–${end}s is outside the ${duration.toFixed(1)}s video`);
  return { start: Math.round(s * 1000) / 1000, end: Math.round(e * 1000) / 1000 };
}
