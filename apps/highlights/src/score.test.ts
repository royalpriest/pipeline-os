import { describe, expect, it } from 'vitest';
import { ManifestSchema, defaultCatalogue, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { features, idealBand, idf, pickHighlights, repetition, scoreOf, title, WEIGHTS, type Segment } from './score.ts';

/** Lay out lines back to back, `secs` each. */
function transcript(lines: [number, string][]): Segment[] {
  let t = 0;
  return lines.map(([secs, text]) => {
    const s = { start: t, end: t + secs, text };
    t += secs;
    return s;
  });
}

// A three-minute baking stream: a rambling intro, one clear highlight, some
// filler, a Whisper repetition loop and a decent second moment.
const stream = transcript([
  [8, 'um so yeah hi everyone uh welcome back to the stream'],
  [8, 'uh I mean you know we are just gonna kind of hang out today'],
  [8, 'so yeah um let me just uh check the chat real quick'],
  [7, "Here's why most sourdough loaves come out flat."],
  [8, 'The secret is hydration! Bakers use way too much water for weak flour.'],
  [8, 'Drop it to seventy percent and your crumb opens up. It is a massive difference!'],
  [8, 'okay um so yeah anyway uh where was I'],
  [8, 'and then and then and then and then and then and then and then'],
  [8, 'and then and then and then and then and then and then and then'],
  [8, 'um yeah so you know whatever'],
  [7, 'What if you only have an hour?'],
  [8, 'Use a hot oven with steam, bake for forty minutes, and let it cool fully.'],
  [8, 'Cutting it early ruins the texture.'],
  [8, 'uh okay chat thank you so much um see you next time'],
]);

describe('pickHighlights', () => {
  const picks = pickHighlights(stream, { top: 3, min: 15, max: 30 });

  it('ranks the hook-driven, specific moment first', () => {
    expect(picks[0]).toMatchObject({ start: 24, title: "Here's why most sourdough loaves come out flat." });
  });

  it('finds the second real moment and skips the intro, filler and repetition loop', () => {
    expect(picks.map((p) => p.start)).toContain(79);
    const loopStart = 55;
    for (const p of picks.slice(0, 2)) expect(p.start >= loopStart && p.start < loopStart + 16).toBe(false);
    expect(picks[0]?.start).not.toBe(0);
  });

  it('returns non-overlapping windows within min/max, best first, scored 0–1', () => {
    for (const p of picks) {
      expect(p.end - p.start).toBeGreaterThanOrEqual(15);
      expect(p.end - p.start).toBeLessThanOrEqual(30);
      expect(p.score).toBeGreaterThanOrEqual(0);
      expect(p.score).toBeLessThanOrEqual(1);
    }
    for (let i = 1; i < picks.length; i++) expect((picks[i - 1] as { score: number }).score).toBeGreaterThanOrEqual((picks[i] as { score: number }).score);
    const sorted = [...picks].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) expect((sorted[i] as { start: number }).start).toBeGreaterThanOrEqual((sorted[i - 1] as { end: number }).end);
  });

  it('produces valid Highlight[] for the type catalogue', () => {
    expect(defaultCatalogue.checkChunk('Highlight[]', picks)).toEqual({ ok: true });
  });

  it('respects --top and returns fewer when there is no room', () => {
    expect(pickHighlights(stream, { top: 1, min: 15, max: 30 })).toHaveLength(1);
    // 112 s of transcript can't hold 50 non-overlapping 15 s windows.
    expect(pickHighlights(stream, { top: 50, min: 15, max: 30 }).length).toBeLessThanOrEqual(7);
  });

  it('is deterministic', () => {
    expect(pickHighlights(stream, { top: 3, min: 15, max: 30 })).toEqual(picks);
  });

  it('handles empty, short and odd input', () => {
    expect(pickHighlights([], { top: 5, min: 15, max: 60 })).toEqual([]);
    expect(pickHighlights([{ start: 0, end: 3, text: '   ' }], { top: 5, min: 15, max: 60 })).toEqual([]);
    // Shorter than min: the whole thing is the highlight.
    const short = pickHighlights([{ start: 0, end: 9, text: 'Why does bread rise? Yeast!' }], { top: 5, min: 15, max: 60 });
    expect(short).toEqual([expect.objectContaining({ start: 0, end: 9, title: 'Why does bread rise?' })]);
    // min > max is treated as a range, not an error.
    expect(pickHighlights(stream, { top: 1, min: 30, max: 15 })).toHaveLength(1);
    // Out-of-order segments are sorted first.
    expect(pickHighlights([...stream].reverse(), { top: 3, min: 15, max: 30 })).toEqual(picks);
  });
});

// An interview vlog, shaped like the real one v1 failed on: an excited
// reaction full of short lines and "crazy"s, then a founder explaining
// something. v1 scored the reaction 0.99 and ranked it first.
const vlog = transcript([
  [4, 'Did it do it?'],
  [3, 'Oh my god.'],
  [4, 'That is so creepy!'],
  [3, 'Yeah. Hold on.'],
  [4, 'So what does it say?'],
  [4, 'Dude. That is crazy!'],
  [4, 'Crazy, crazy stuff. Insane.'],
  [3, 'Okay. Wow.'],
  [9, 'If you look at a traditional gaming PC, they are loud because the graphics cards pull hundreds of watts and need serious cooling.'],
  [8, 'This chip is half the width of a normal card and built only for running models, so it sips power.'],
  [8, 'That lets us design a quiet box that sits on a shelf instead of under a desk.'],
  [4, 'Okay. Nice, man.'],
]);

describe('on a real-world shape: banter versus explanation', () => {
  it('picks the explanation over the excited reaction', () => {
    const [best] = pickHighlights(vlog, { top: 1, min: 15, max: 40 });
    expect(best?.title).toMatch(/^If you look at a traditional gaming PC/);
  });
});

describe('features', () => {
  const segs = transcript([
    [5, 'Bread is flour and water.'],
    [5, 'Bread needs salt.'],
    [5, 'Laminated croissant dough needs cold butter.'],
  ]);
  const idfs = idf(segs);
  const maxIdf = Math.max(...idfs.values());
  const f = (text: string, secs = 10) => features(text, secs, idfs, maxIdf);

  it('spots hooks: hook phrases, real questions and numbers', () => {
    expect(f('Why does bread rise? Because of yeast.').hook).toBe(1);
    expect(f("Here's how to fix it.").hook).toBe(1);
    expect(f('If you bake at home, this matters.').hook).toBe(1);
    expect(f('Can a home oven ever match a bakery? Almost.').hook).toBe(0.6);
    // A short question needs what came before it.
    expect(f('Did it work? Oh wow.').hook).toBe(0.2);
    expect(f('Bake at 250 degrees.').hook).toBe(0.3);
    expect(f('The oven was warm.').hook).toBe(0);
    // Everyday "you have to" is not a hook.
    expect(f('You have to put it in the fridge.').hook).toBe(0);
  });

  it('tells substance from banter by sentence length', () => {
    const banter = 'Dude. Oh my god. That is so bad. Yeah. I feel like. It is a good thing.';
    const story = 'We delivered one to a guy who wanted to lose weight and he had a camera in the kitchen. Every time he ate, it sent him a notification asking him to log what he just ate.';
    expect(f(banter).substance).toBe(0);
    expect(f(story).substance).toBe(1);
  });

  it('rewards rarer vocabulary', () => {
    expect(f('Laminated croissant dough needs cold butter.').specific).toBeGreaterThan(f('Bread needs salt.').specific);
  });

  it('measures whether a clip stands on its own', () => {
    expect(f('Bakers use too much water.').complete).toBe(1);
    expect(f("Here's why bread goes flat.").complete).toBe(1);
    // Opens mid-conversation, or points at something the viewer hasn't seen.
    expect(f('Yeah. Bakers use too much water.').complete).toBeCloseTo(0.3);
    expect(f('This one is cold.').complete).toBeCloseTo(0.65);
    expect(f('and then the').complete).toBe(0);
  });

  it('measures emphasis per second, so a long stretch of banter does not max it out', () => {
    expect(f('It was insane! Huge difference!', 10).emphasis).toBe(1);
    expect(f('One calm sentence. Then a big one!', 30).emphasis).toBeCloseTo(1 / 3);
    expect(f('That is crazy. A long calm explanation follows. Crazy.', 40).emphasis).toBe(0.5);
  });

  it('prefers a lively but followable pace', () => {
    const tenWords = 'one two three four five six seven eight nine ten';
    expect(f(tenWords, 3.5).pace).toBe(1); // ~2.9 words/s
    expect(f(tenWords, 2.3).pace).toBe(1); // ~4.3 words/s: fast, as creators talk
    expect(f(tenWords, 20).pace).toBe(0); // 0.5 words/s
    expect(f(tenWords, 1.5).pace).toBe(0); // 6.7 words/s
  });

  it('prefers clips long enough for a setup and a payoff', () => {
    const text = 'A plain sentence.';
    expect(f(text, 30).length).toBe(1);
    expect(f(text, 15).length).toBeCloseTo(0.5);
    expect(f(text, 10).length).toBe(0);
    expect(f(text, 60).length).toBeCloseTo(1 / 3);
    // The band narrows to the user's range, so --max 15 doesn't punish every candidate.
    expect(idealBand(5, 15)).toEqual([5, 15]);
    expect(idealBand(15, 30)).toEqual([20, 30]);
    expect(idealBand(50, 90)).toEqual([50, 90]); // no overlap with 20–45: the user's range wins
  });

  it('penalises fillers and repetition loops', () => {
    expect(f('Use a hot oven and bake it for forty minutes.').clean).toBe(1);
    expect(f('um uh you know um I mean uh').clean).toBe(0);
    expect(repetition('and then and then and then and then and then'.split(' '))).toBeGreaterThan(0.5);
    expect(repetition('use a hot oven and bake for forty minutes then cool'.split(' '))).toBe(0);
  });

  it('weights sum to 1, so scores stay in 0–1', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(scoreOf({ substance: 1, hook: 1, specific: 1, emphasis: 1, complete: 1, length: 1, pace: 1, clean: 1 })).toBeCloseTo(1);
  });
});

describe('title', () => {
  it('uses the opening sentence, cut at a word boundary', () => {
    expect(title('Short one. More text.')).toBe('Short one.');
    const long = title(`${'word '.repeat(30)}end.`, 40);
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/wor…$/);
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Transcript → Highlight[], no network, no assets', () => {
    expect(validate(ManifestSchema, manifest).ok).toBe(true);
    expect(manifest).toMatchObject({ input: 'Transcript', output: 'Highlight[]', permissions: { network: false } });
    expect(manifest).not.toHaveProperty('assets');
  });
});
