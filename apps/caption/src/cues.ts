/**
 * Turns transcript segments into on-screen captions for one clip.
 *
 * Word times come from the transcript when it has them (transcribe 1.1+
 * records each word's time). For older transcripts with segment times only,
 * they are estimated: each segment's duration is shared among its words in
 * proportion to their length (longer words take longer to say). Words are
 * then grouped a few at a time into cues, Shorts style.
 */

export interface Segment {
  start: number;
  end: number;
  text: string;
  /** Per-word times in source seconds, when the transcript has them. */
  words?: { start: number; end: number; text: string }[];
}

export interface Word {
  text: string;
  /** Seconds from the start of the clip. */
  start: number;
  end: number;
}

export interface Cue {
  words: Word[];
  start: number;
  end: number;
}

/** Words with their times, for the part of the transcript inside [clipStart, clipEnd] (source seconds). */
export function wordsForClip(segments: Segment[], clipStart: number, clipEnd: number): Word[] {
  const out: Word[] = [];
  for (const seg of segments) {
    if (seg.end <= clipStart || seg.start >= clipEnd) continue;
    for (const { text, start, end } of seg.words?.length ? seg.words : estimate(seg)) {
      // Keep words whose middle falls inside the clip, so a word cut in half at the edge isn't shown.
      const mid = (start + end) / 2;
      if (mid < clipStart || mid >= clipEnd) continue;
      out.push({ text, start: round(Math.max(0, start - clipStart)), end: round(Math.min(clipEnd, end) - clipStart) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Share a segment's time among its words by length (source seconds). */
function estimate(seg: Segment): Word[] {
  const tokens = seg.text.trim().split(/\s+/).filter(Boolean);
  const weights = tokens.map((t) => t.length + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, seg.end - seg.start);
  let at = seg.start;
  return tokens.map((text, i) => {
    const start = at;
    at += (span * (weights[i] as number)) / total;
    return { text, start, end: at };
  });
}

/**
 * Group words into cues of at most `perCue`, breaking early at the end of a
 * sentence or at a pause, so a caption never spans two thoughts. Each cue
 * stays up until the next one starts (or `hold` seconds after its last word,
 * whichever is sooner), so captions don't flicker off between words.
 */
export function groupCues(words: Word[], perCue: number, opts: { pause?: number; hold?: number } = {}): Cue[] {
  const pause = opts.pause ?? 0.6;
  const hold = opts.hold ?? 0.5;
  const cues: Cue[] = [];
  let current: Word[] = [];
  const flush = () => {
    if (!current.length) return;
    cues.push({ words: current, start: (current[0] as Word).start, end: (current.at(-1) as Word).end });
    current = [];
  };
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (current.length && prev && w.start - prev.end > pause) flush();
    current.push(w);
    if (current.length >= perCue || /[.!?]["')]?$/.test(w.text)) flush();
  });
  flush();
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    c.end = round(next ? Math.min(next.start, c.end + hold) : c.end + hold);
  });
  return cues;
}

/** The cue on screen at time t (clip seconds), and which of its words is being said. */
export function cueAt(cues: Cue[], t: number): { cue: Cue; word: number } | undefined {
  // Cues are sorted and non-overlapping, so binary search.
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid] as Cue;
    if (t < c.start) hi = mid - 1;
    else if (t >= c.end) lo = mid + 1;
    else {
      let word = c.words.findIndex((w) => t < w.end);
      if (word === -1) word = c.words.length - 1;
      return { cue: c, word };
    }
  }
  return undefined;
}

/** Lines of words that fit `maxWidth`, measured by `measure`. A single word too wide still gets its own line. */
export function wrap(words: string[], maxWidth: number, measure: (s: string) => number): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  for (const w of words) {
    const next = [...line, w];
    if (line.length && measure(next.join(' ')) > maxWidth) {
      lines.push(line);
      line = [w];
    } else {
      line = next;
    }
  }
  if (line.length) lines.push(line);
  return lines;
}

const round = (x: number) => Math.round(x * 1000) / 1000;
