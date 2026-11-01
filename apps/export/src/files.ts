export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface ClipInfo {
  start: number;
  end: number;
  aspect: string;
  title?: string;
}

/** A short, safe file name from a title: "01-and-so-my-fellow-americans". */
export function slug(text: string, max = 48): string {
  const s = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // combining accents left by NFKD
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  // Cut at the last whole word, unless the limit already falls on a word boundary.
  if (s[max] === '-') return cut;
  return cut.slice(0, cut.lastIndexOf('-') > max / 2 ? cut.lastIndexOf('-') : max).replace(/-+$/, '');
}

/** File names for each clip, numbered in pipeline order (best first), never colliding. */
export function clipNames(clips: ClipInfo[]): string[] {
  const width = Math.max(2, String(clips.length).length);
  return clips.map((c, i) => {
    const n = String(i + 1).padStart(width, '0');
    const s = slug(c.title ?? '');
    return s ? `${n}-${s}` : `${n}-clip`;
  });
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

/**
 * SubRip captions for one clip: the transcript segments inside it, in clip
 * time. A segment counts only if a real part of it is in the clip (half of
 * it, or a second), so the padding around a clip doesn't pull in slivers
 * of the sentences before and after.
 */
export function srtForClip(segments: Segment[], clip: { start: number; end: number }): string {
  const overlap = (s: Segment) => Math.min(s.end, clip.end) - Math.max(s.start, clip.start);
  const cues = segments
    .filter((s) => s.text.trim() && overlap(s) > 0 && overlap(s) >= Math.min(1, (s.end - s.start) / 2))
    .map((s) => ({
      start: Math.max(0, s.start - clip.start),
      end: Math.min(clip.end, s.end) - clip.start,
      text: s.text.trim(),
    }))
    .filter((c) => c.end > c.start);
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
}

/** RFC 4180 CSV. */
export function csv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function clock(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
