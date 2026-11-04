/**
 * The caption typeface ships with the app as a kernel-managed asset
 * (Inter Display Black, SIL Open Font License), so clips look the same on
 * every OS instead of depending on which heavy sans-serif the system has.
 */

/** The name the bundled font is registered under; distinct from any installed "Inter". */
export const CAPTION_FAMILY = 'Pipeline Caption';
export const FONT_ASSET = 'InterDisplay-Black.woff2';

/** Bundled font first; system fonts only for characters it doesn't have (e.g. CJK, emoji). */
export const FONT_STACK = `"${CAPTION_FAMILY}", "Inter", "Helvetica Neue", Helvetica, Arial, "DejaVu Sans", sans-serif`;

/** The parts of a FontFaceSet this needs: the worker's `self.fonts`. */
export interface FontSet {
  add(face: FontFace): unknown;
}

/**
 * Registers the font for canvas drawing in this worker. Built from bytes,
 * so nothing is fetched (the worker's CSP would refuse a font URL anyway).
 */
export async function loadCaptionFont(file: Blob, fonts: FontSet | undefined = (globalThis as { fonts?: FontSet }).fonts): Promise<void> {
  if (!fonts || typeof FontFace === 'undefined') throw new Error('this browser cannot load fonts in a worker');
  const face = new FontFace(CAPTION_FAMILY, await file.arrayBuffer(), { weight: '900', style: 'normal' });
  await face.load();
  fonts.add(face);
}
