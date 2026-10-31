/**
 * Picks the best short-clip moments from a transcript, using text alone.
 *
 * Heuristic v1: no model download, deterministic and fast (a 30-minute
 * transcript scores in milliseconds), so it's easy to test and tune. Each
 * candidate window gets features in [0, 1], combined with fixed weights:
 *
 *   hook        opens with a question, a "here's why"-style phrase or a number
 *   specific    uses vocabulary that is rare in the rest of the video
 *   emphasis    exclamations and intensifiers
 *   complete    starts at a sentence start and ends at a sentence end
 *   length      long enough to hold a setup and a payoff (20–45 s works for Shorts)
 *   pace        lively but followable speech (≈2.5–3.5 words/s)
 *   clean       few fillers ("um", "you know") and no repetition loops
 */

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Highlight {
  start: number;
  end: number;
  /** 0–1. Comparable across videos: it is not normalised to the best candidate. */
  score: number;
  title?: string;
}

export interface Options {
  top: number;
  min: number;
  max: number;
}

export const WEIGHTS = { hook: 0.2, specific: 0.2, emphasis: 0.15, complete: 0.2, length: 0.1, pace: 0.05, clean: 0.1 } as const;

/** The length band that scores 1, before narrowing to the user's --min/--max. */
export const IDEAL_SECONDS: readonly [number, number] = [20, 45];
export type Features = Record<keyof typeof WEIGHTS, number>;

const STOP = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by
  can could did do does doing down during each few for from further had has have having he her here hers herself him
  himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other
  our ours ourselves out over own same she should so some such than that the their theirs them themselves then there
  these they this those through to too under until up very was we were what when where which while who whom why will
  with would you your yours yourself yourselves im youre its dont thats theres gonna wanna got get gets going go really
  um uh like yeah okay ok oh well kind sort know mean thing things lot right also one two`.split(/\s+/),
);

const FILLERS = /\b(um+|uh+|erm|hmm+|you know|i mean|kind of|sort of|basically|literally)\b/g;
const HOOKS =
  /^(here'?s (why|how|what|the)|the (secret|trick|truth|problem|reason|key|mistake)|this is (why|how|the)|nobody|no one|never|stop|why|how|what if|did you know|imagine|the (best|worst|biggest)|if you|you (won'?t|need|have to|should))\b/;
const INTENSIFIERS = /\b(insane|crazy|amazing|incredible|unbelievable|huge|massive|wild|literally|best|worst|biggest|never|always|everything|nothing|secret|shocking|game.?changer|mind.?blowing)\b/g;

const words = (text: string): string[] => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
const content = (text: string): string[] => words(text).map((w) => w.replace(/'/g, '')).filter((w) => w.length > 2 && !STOP.has(w));
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const firstSentence = (text: string): string => (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text).trim();

/** Inverse document frequency of each content word, with segments as documents. */
export function idf(segments: Segment[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const s of segments) for (const w of new Set(content(s.text))) df.set(w, (df.get(w) ?? 0) + 1);
  const n = segments.length;
  return new Map([...df].map(([w, d]) => [w, Math.log((n + 1) / (d + 1)) + 1]));
}

/** IDEAL_SECONDS narrowed to [min, max]; if they don't overlap, [min, max] itself. */
export function idealBand(min: number, max: number): [number, number] {
  const lo = Math.max(min, IDEAL_SECONDS[0]);
  const hi = Math.min(max, IDEAL_SECONDS[1]);
  return lo <= hi ? [lo, hi] : [min, max];
}

export function features(
  text: string,
  duration: number,
  idfs: Map<string, number>,
  maxIdf: number,
  band: [number, number] = [...IDEAL_SECONDS],
): Features {
  const lower = text.toLowerCase();
  const tokens = words(text);
  const opening = firstSentence(text).toLowerCase();

  const hook = clamp((opening.endsWith('?') ? 1 : 0) + (HOOKS.test(opening) ? 1 : 0) + (/\d/.test(opening) ? 0.5 : 0));

  const terms = content(text);
  const specific = terms.length && maxIdf > 0 ? clamp(terms.reduce((s, w) => s + (idfs.get(w) ?? maxIdf), 0) / terms.length / maxIdf) : 0;

  const exclaims = (text.match(/!/g) ?? []).length;
  const intense = (lower.match(INTENSIFIERS) ?? []).length;
  // A couple of emphatic moments is plenty; counting (not averaging) means
  // including the setup before a punchline doesn't dilute it.
  const emphasis = clamp((exclaims + intense) / 2);

  const startsWell = /^["'(]?[A-Z0-9]/.test(text.trim());
  const endsWell = /[.!?]["')]?$/.test(text.trim());
  const complete = (startsWell ? 0.5 : 0) + (endsWell ? 0.5 : 0);

  // 1 inside the band, falling to 0 at half its lower edge or 1.5× its upper edge.
  const [lo, hi] = band;
  const length = duration < lo ? clamp((duration - lo / 2) / (lo / 2)) : duration > hi ? clamp((1.5 * hi - duration) / (0.5 * hi)) : 1;

  const wps = duration > 0 ? tokens.length / duration : 0;
  const pace = wps >= 2.5 && wps <= 3.5 ? 1 : wps < 2.5 ? clamp((wps - 1) / 1.5) : clamp((5 - wps) / 1.5);

  const fillers = (lower.match(FILLERS) ?? []).length;
  const clean = clamp(1 - (tokens.length ? (fillers / tokens.length) * 8 : 1) - repetition(tokens) * 2);

  return { hook, specific, emphasis, complete, length, pace, clean };
}

/** Share of 4-grams that occur more than once: Whisper's repetition loops score high. */
export function repetition(tokens: string[]): number {
  if (tokens.length < 8) return 0;
  const seen = new Map<string, number>();
  for (let i = 0; i + 4 <= tokens.length; i++) {
    const g = tokens.slice(i, i + 4).join(' ');
    seen.set(g, (seen.get(g) ?? 0) + 1);
  }
  let repeated = 0;
  for (const c of seen.values()) if (c > 1) repeated += c;
  return repeated / (tokens.length - 3);
}

export const scoreOf = (f: Features): number =>
  (Object.keys(WEIGHTS) as (keyof Features)[]).reduce((s, k) => s + WEIGHTS[k] * f[k], 0);

export function title(text: string, max = 70): string {
  const s = firstSentence(text).replace(/\s+/g, ' ');
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2))}…`;
}

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Candidates are runs of consecutive segments lasting between `min` and
 * `max` seconds. The best `top` that don't overlap win, best first.
 */
export function pickHighlights(segments: Segment[], opts: Options): Highlight[] {
  const segs = segments.filter((s) => s.text.trim() && s.end > s.start).sort((a, b) => a.start - b.start);
  if (!segs.length) return [];
  const min = Math.min(opts.min, opts.max);
  const max = Math.max(opts.min, opts.max);

  const idfs = idf(segs);
  const maxIdf = Math.max(0, ...idfs.values());
  const band = idealBand(min, max);

  const candidates: Highlight[] = [];
  for (let i = 0; i < segs.length; i++) {
    const start = (segs[i] as Segment).start;
    let text = '';
    for (let j = i; j < segs.length; j++) {
      const seg = segs[j] as Segment;
      const duration = seg.end - start;
      if (duration > max) break;
      text = text ? `${text} ${seg.text.trim()}` : seg.text.trim();
      if (duration < min) continue;
      candidates.push({ start, end: seg.end, score: round(scoreOf(features(text, duration, idfs, maxIdf, band)), 3), title: title(text) });
    }
  }

  // A video shorter than `min` is one highlight, if it has any speech.
  if (!candidates.length) {
    const first = segs[0] as Segment;
    const last = segs.at(-1) as Segment;
    const text = segs.map((s) => s.text.trim()).join(' ');
    const duration = last.end - first.start;
    if (duration > max) return [];
    return [{ start: first.start, end: last.end, score: round(scoreOf(features(text, duration, idfs, maxIdf, band)), 3), title: title(text) }];
  }

  // Best first; ties go to the earlier, then shorter, window.
  candidates.sort((a, b) => b.score - a.score || a.start - b.start || a.end - b.end);
  const picked: Highlight[] = [];
  for (const c of candidates) {
    if (picked.length >= opts.top) break;
    if (picked.some((p) => c.start < p.end && p.start < c.end)) continue;
    picked.push(c);
  }
  return picked;
}
