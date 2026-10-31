/** The catalogue's Transcript@1 shape. */
export interface Segment {
  start: number;
  end: number;
  text: string;
}
export interface Transcript {
  language?: string;
  segments: Segment[];
}

/** What the transformers.js ASR pipeline returns with `return_timestamps: true`. */
export interface AsrOutput {
  text: string;
  chunks?: { timestamp: [number | null, number | null]; text: string }[];
}

const round = (x: number) => Math.round(x * 100) / 100;

/**
 * Turn Whisper's chunks into transcript segments: trims text, drops empty
 * and non-speech chunks ("[BLANK_AUDIO]", "(music)"), fills a missing end
 * with the next start or the audio's end, and keeps times inside the audio.
 */
export function toTranscript(out: AsrOutput, durationSec: number, language?: string): Transcript {
  const chunks = out.chunks ?? (out.text.trim() ? [{ timestamp: [0, durationSec] as [number, number], text: out.text }] : []);
  const segments: Segment[] = [];
  chunks.forEach((c, i) => {
    const text = c.text.trim();
    if (!text || /^[[(][^\])]*[\])]$/.test(text)) return;
    const start = Math.min(Math.max(0, c.timestamp[0] ?? 0), durationSec);
    const nextStart = chunks[i + 1]?.timestamp[0];
    const end = Math.min(Math.max(start, c.timestamp[1] ?? nextStart ?? durationSec), durationSec);
    segments.push({ start: round(start), end: round(end), text });
  });
  return { ...(language && { language }), segments };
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
