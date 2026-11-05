/**
 * Picks the best short-clip moments from a transcript, using text alone.
 *
 * Heuristic v2: no model download, deterministic and fast (a 30-minute
 * transcript scores in milliseconds), so it's easy to test and tune. Each
 * candidate window gets features in [0, 1], combined with fixed weights:
 *
 *   substance   full sentences, not banter: average words per sentence
 *   hook        opens with a "here's why"/"if you"-style phrase, a real question or a number
 *   specific    uses vocabulary that is rare in the rest of the video
 *   complete    stands on its own: doesn't open mid-thought ("And…", "Yeah.", "It…")
 *   emphasis    exclamations and intensifiers, per second (not a count, which every vlog maxes out)
 *   clean       few fillers ("um", "you know") and no repetition loops
 *   length      long enough to hold a setup and a payoff (20–45 s works for Shorts)
 *   pace        speech people can follow (≈2.2–4.5 words/s; creators talk fast)
 *
 * v1 was tuned on synthetic transcripts. On a real 22-minute interview vlog
 * its hook, emphasis and complete features were 1 for almost every window,
 * so banter ("Did it do it? Oh my god.") outranked explanations. v2 grades
 * those features and adds substance.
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

export const WEIGHTS = {
  substance: 0.2,
  hook: 0.15,
  specific: 0.15,
  complete: 0.15,
  emphasis: 0.1,
  clean: 0.1,
  length: 0.1,
  pace: 0.05,
} as const;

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
  /^(here'?s (why|how|what|the)|the (secret|trick|truth|problem|reason|key|mistake)|this is (why|how|the)|nobody|no one|never|stop|why|how|what if|did you know|imagine|the (best|worst|biggest)|if you|you (won'?t believe|need to know|have to see|should never))\b/;
const INTENSIFIERS = /\b(insane|crazy|amazing|incredible|unbelievable|huge|massive|wild|literally|best|worst|biggest|never|always|everything|nothing|secret|shocking|game.?changer|mind.?blowing)\b/g;

/** Openers that lean on what came before: a clip starting here starts mid-conversation. */
const DEPENDENT = /^(and|but|so|or|because|then|also|yeah|yep|yes|no|okay|ok|alright|all right|right|oh|wow|dude|um|uh|well|like|anyway|again|hey|great|nice|sorry|exactly|totally)\b/;
/** Openers that point at something the viewer hasn't seen. */
const POINTING = /^(it|it's|that|that's|this|they|them|he|she|those|these)\b/;

const sentences = (text: string): string[] => text.match(/[^.!?]+[.!?]*/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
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

  // A question only hooks if it sets something up; "Did it do it?" needs what came before.
  const openingWords = words(opening).length;
  const question = opening.endsWith('?') ? (openingWords >= 6 ? 0.6 : 0.2) : 0;
  const hook = clamp(Math.max(HOOKS.test(opening) ? 1 : 0, question) + (/\d/.test(opening) ? 0.3 : 0));

  const terms = content(text);
  const specific = terms.length && maxIdf > 0 ? clamp(terms.reduce((s, w) => s + (idfs.get(w) ?? maxIdf), 0) / terms.length / maxIdf) : 0;

  // Explanations and stories run 12–20 words a sentence; banter and crosstalk 2–6.
  const said = sentences(text);
  const substance = said.length ? clamp((tokens.length / said.length - 4) / 12) : 0;

  // About one emphatic moment every 10 s is the most that counts.
  const exclaims = (text.match(/!/g) ?? []).length;
  const intense = (lower.match(INTENSIFIERS) ?? []).length;
  const emphasis = duration > 0 ? clamp((exclaims + intense) / (duration / 10)) : 0;

  const first = lower.trim().replace(/^["'(]+/, '');
  const startsAlone = DEPENDENT.test(first) ? 0 : POINTING.test(first) ? 0.5 : 1;
  const endsWell = /[.!?]["')]?$/.test(text.trim()) ? 1 : 0;
  const complete = 0.7 * startsAlone + 0.3 * endsWell;

  // 1 inside the band, falling to 0 at half its lower edge or 1.5× its upper edge.
  const [lo, hi] = band;
  const length = duration < lo ? clamp((duration - lo / 2) / (lo / 2)) : duration > hi ? clamp((1.5 * hi - duration) / (0.5 * hi)) : 1;

  const wps = duration > 0 ? tokens.length / duration : 0;
  const pace = wps >= 2.2 && wps <= 4.5 ? 1 : wps < 2.2 ? clamp((wps - 1) / 1.2) : clamp((6 - wps) / 1.5);

  const fillers = (lower.match(FILLERS) ?? []).length;
  const clean = clamp(1 - (tokens.length ? (fillers / tokens.length) * 8 : 1) - repetition(tokens) * 2);

  return { substance, hook, specific, complete, emphasis, clean, length, pace };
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
