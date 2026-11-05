/** The catalogue's Transcript@1 shape. */
export interface Word {
  start: number;
  end: number;
  text: string;
}
export interface Segment {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}
export interface Transcript {
  language?: string;
  segments: Segment[];
}

/** What the transformers.js ASR pipeline returns with `return_timestamps: 'word'`: one chunk per word. */
export interface AsrOutput {
  text: string;
  chunks?: { timestamp: [number | null, number | null]; text: string }[];
}

/** Where segments break: after a sentence, at a pause, or once one runs this long. */
export const SEGMENT = { pauseSec: 1, maxSec: 12 } as const;

/**
 * Faster than anyone talks (people manage 2–5 words a second, 7 at a
 * stretch). Whisper's hallucinations — "Thanks for watching!" over silence,
 * a line repeated five times, a sentence written twice where two 30 s
 * windows overlap — get squeezed into almost no time, often exactly 0 s at
 * a window boundary. Segments of two or more words faster than this are
 * dropped.
 */
export const MAX_WORDS_PER_SEC = 15;

const round = (x: number) => Math.round(x * 100) / 100;
const sentenceEnd = /[.!?…]["')\]]*$/;
const clauseEnd = /[,;:—–-]["')\]]*$/;

/**
 * Turn Whisper's word chunks into a transcript: words with their own times,
 * grouped into segments of about a sentence.
 *
 * Cleans up on the way: trims words, drops non-speech tags ("[BLANK_AUDIO]",
 * "(music)", even when Whisper splits them over several words), fills a
 * missing end with the next start or the audio's end, keeps times inside the
 * audio and in order, and drops hallucinated segments (see `spoken`).
 *
 * A segment ends after a word that ends a sentence, before a pause of
 * `SEGMENT.pauseSec`, or when it would run past `SEGMENT.maxSec` (at the last
 * comma if there is one, so long run-on speech still splits at a clause).
 */
export function toTranscript(out: AsrOutput, durationSec: number, language?: string): Transcript {
  const lang = language ? { language } : {};
  if (!out.chunks) {
    // No timings at all: one untimed segment for the whole audio.
    const text = out.text.trim();
    return { ...lang, segments: text ? [{ start: 0, end: round(durationSec), text }] : [] };
  }
  const chunks = out.chunks;
  const clamp = (x: number) => Math.min(Math.max(0, x), durationSec);

  const words: Word[] = [];
  let inTag: string | undefined;
  chunks.forEach((c, i) => {
    for (const text of c.text.trim().split(/\s+/).filter(Boolean)) {
      if (inTag) {
        if (text.includes(inTag)) inTag = undefined;
        continue;
      }
      const open = /^[[(]/.exec(text)?.[0];
      if (open) {
        const close = open === '[' ? ']' : ')';
        if (!text.includes(close)) inTag = close;
        continue;
      }
      const prev = words.at(-1);
      const start = Math.max(clamp(c.timestamp[0] ?? prev?.end ?? 0), prev?.start ?? 0);
      const end = Math.max(start, clamp(c.timestamp[1] ?? chunks[i + 1]?.timestamp[0] ?? durationSec));
      words.push({ start: round(start), end: round(end), text });
    }
  });

  const segments: Segment[] = [];
  const current: Word[] = [];
  const flush = (n = current.length) => {
    const taken = current.splice(0, n);
    if (!taken.length) return;
    segments.push({
      start: (taken[0] as Word).start,
      end: (taken.at(-1) as Word).end,
      text: taken.map((w) => w.text).join(' '),
      words: taken,
    });
  };
  for (const w of words) {
    const last = current.at(-1);
    if (last && w.start - last.end >= SEGMENT.pauseSec) flush();
    const first = current[0];
    if (first && w.end - first.start > SEGMENT.maxSec) {
      const comma = current.findLastIndex((x) => clauseEnd.test(x.text));
      flush(comma >= 0 ? comma + 1 : current.length);
    }
    current.push(w);
    if (sentenceEnd.test(w.text)) flush();
  }
  flush();
  return { ...lang, segments: segments.filter(spoken) };
}

/** False for a segment no one could have said in its time: a hallucination (see MAX_WORDS_PER_SEC). */
export function spoken(seg: Segment): boolean {
  const n = seg.words?.length ?? 0;
  return n < 2 || seg.end - seg.start >= n / MAX_WORDS_PER_SEC;
}

/**
 * How many 30 s windows the pipeline will run for `samples` of audio,
 * mirroring transformers.js's chunking (window minus a stride each side).
 */
export function countWindows(samples: number, rate: number, chunkSec: number, strideSec: number): number {
  const window = rate * chunkSec;
  const jump = window - 2 * rate * strideSec;
  if (samples <= window) return 1;
  return 1 + Math.ceil((samples - window) / jump);
}
