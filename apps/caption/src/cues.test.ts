import { describe, expect, it } from 'vitest';
import { ManifestSchema, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { cueAt, groupCues, wordsForClip, wrap, type Word } from './cues.ts';
import { anchorY, metrics } from './render.ts';

const segments = [
  { start: 10, end: 14, text: 'And so my fellow Americans,' },
  { start: 14, end: 17, text: 'ask not what your country can do for you.' },
  { start: 20, end: 22, text: 'Ask what you can do.' },
];

describe('wordsForClip', () => {
  it('spreads each segment over its words by length and makes times clip-relative', () => {
    const words = wordsForClip(segments.slice(0, 1), 10, 30);
    expect(words.map((w) => w.text)).toEqual(['And', 'so', 'my', 'fellow', 'Americans,']);
    expect(words[0]?.start).toBe(0);
    expect(words.at(-1)?.end).toBeCloseTo(4);
    // Longer words get longer: "Americans," (10 letters) vs "so" (2).
    const dur = (w: Word) => w.end - w.start;
    expect(dur(words[4] as Word)).toBeGreaterThan(3 * dur(words[1] as Word));
    // Back to back, no gaps.
    for (let i = 1; i < words.length; i++) expect(words[i]?.start).toBeCloseTo(words[i - 1]?.end as number);
  });

  it('keeps only words whose middle is inside the clip', () => {
    // Clip 15–21: drops the first segment, part of the second, keeps the start of the third.
    const words = wordsForClip(segments, 15, 21);
    expect(words[0]?.text).not.toBe('ask');
    expect(words.some((w) => w.text === 'Ask')).toBe(true);
    expect(words.some((w) => w.text === 'Americans,')).toBe(false);
    for (const w of words) {
      expect(w.start).toBeGreaterThanOrEqual(0);
      expect(w.end).toBeLessThanOrEqual(6);
    }
  });

  it("uses the transcript's own word times when it has them", () => {
    const timed = [
      {
        start: 10,
        end: 14,
        text: 'And so Americans,',
        words: [
          { start: 10.5, end: 10.8, text: 'And' },
          { start: 10.8, end: 11.2, text: 'so' },
          { start: 11.2, end: 13.6, text: 'Americans,' },
        ],
      },
    ];
    expect(wordsForClip(timed, 10, 30)).toEqual([
      { text: 'And', start: 0.5, end: 0.8 },
      { text: 'so', start: 0.8, end: 1.2 },
      { text: 'Americans,', start: 1.2, end: 3.6 },
    ]);
    // Same edge rule: in a clip of 10.7–12, "And" (middle 10.65) and "Americans," (middle 12.4) fall outside.
    expect(wordsForClip(timed, 10.7, 12).map((w) => w.text)).toEqual(['so']);
  });

  it('returns nothing for a clip with no speech', () => {
    expect(wordsForClip(segments, 30, 40)).toEqual([]);
  });
});

describe('groupCues', () => {
  const words = wordsForClip(segments, 10, 30);
  const cues = groupCues(words, 3);

  it('shows at most N words at a time and never runs across a sentence end', () => {
    for (const c of cues) expect(c.words.length).toBeLessThanOrEqual(3);
    expect(cues.map((c) => c.words.map((w) => w.text).join(' '))).toEqual([
      'And so my',
      'fellow Americans, ask',
      'not what your',
      'country can do',
      'for you.',
      'Ask what you',
      'can do.',
    ]);
  });

  it('breaks at a pause, holds a caption briefly, and never overlaps the next', () => {
    const youDot = cues.find((c) => c.words.at(-1)?.text === 'you.');
    // "for you." ends at 7 s; the next caption starts at 10 s, so it holds 0.5 s then clears.
    expect(youDot?.end).toBeCloseTo(7.5);
    for (let i = 1; i < cues.length; i++) expect(cues[i]?.start).toBeGreaterThanOrEqual(cues[i - 1]?.end as number);
  });

  it('respects --words 1', () => {
    expect(groupCues(words, 1).every((c) => c.words.length === 1)).toBe(true);
  });
});

describe('cueAt', () => {
  const cues = groupCues(wordsForClip(segments, 10, 30), 3);

  it('finds the caption and the word being said', () => {
    const first = cueAt(cues, 0.1);
    expect(first?.cue.words.map((w) => w.text)).toEqual(['And', 'so', 'my']);
    expect(first?.word).toBe(0);
    const later = cueAt(cues, (cues[0]?.words[2]?.start as number) + 0.01);
    expect(later?.word).toBe(2);
  });

  it('shows nothing in silences', () => {
    expect(cueAt(cues, 8.5)).toBeUndefined();
    expect(cueAt(cues, 999)).toBeUndefined();
    expect(cueAt([], 1)).toBeUndefined();
  });
});

describe('layout', () => {
  const measure = (s: string) => s.length * 10;

  it('wraps words to the width, keeping a too-long word on its own line', () => {
    expect(wrap(['AND', 'SO', 'MY'], 100, measure)).toEqual([['AND', 'SO', 'MY']]);
    expect(wrap(['FELLOW', 'AMERICANS,', 'ASK'], 100, measure)).toEqual([['FELLOW'], ['AMERICANS,'], ['ASK']]);
    expect(wrap(['SUPERCALIFRAGILISTIC'], 50, measure)).toEqual([['SUPERCALIFRAGILISTIC']]);
  });

  it('scales the font with the frame and places captions by position', () => {
    expect(metrics(406, 720).size).toBe(35);
    expect(metrics(1080, 1920).size).toBe(92);
    expect(anchorY(1920, 'bottom')).toBeCloseTo(1382.4);
    expect(anchorY(1920, 'top')).toBeLessThan(anchorY(1920, 'middle'));
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Clip[] → Clip[], may read Transcript, no network', () => {
    expect(validate(ManifestSchema, manifest).ok).toBe(true);
    expect(manifest).toMatchObject({ input: 'Clip[]', output: 'Clip[]', permissions: { read: ['Transcript'], network: false } });
  });
});
