import { describe, expect, it } from 'vitest';
import { ParseError, formatPipeline, parsePipeline } from './parse.ts';

describe('parsePipeline', () => {
  it('compiles the text shell syntax to a pipeline file', () => {
    expect(parsePipeline('vault:stream.mp4 | transcribe@^2 | highlights --top 5 | cut-shorts --aspect=9:16 | caption --burn')).toEqual({
      steps: [
        { source: 'vault:stream.mp4' },
        { app: 'transcribe@^2' },
        { app: 'highlights', options: { top: '5' } },
        { app: 'cut-shorts', options: { aspect: '9:16' } },
        { app: 'caption', options: { burn: true } },
      ],
    });
  });

  it('handles quotes, tight pipes and negative numbers', () => {
    expect(parsePipeline(`vault:"my file.txt"|upper --title 'A | B' --offset -5`)).toEqual({
      steps: [{ source: 'vault:my file.txt' }, { app: 'upper', options: { title: 'A | B', offset: '-5' } }],
    });
  });

  it('round-trips through formatPipeline', () => {
    const text = 'vault:"my file.txt" | highlights --top 5 --title "Best bits" | caption --burn';
    expect(formatPipeline(parsePipeline(text))).toBe(text);
  });

  it.each([
    ['', 'empty pipeline', 0],
    ['| upper', 'pipeline starts with |', 0],
    ['vault:a.txt | | upper', 'missing app after |', 12],
    ['vault:a.txt |', 'missing app after |', 12],
    ['upper', 'pipelines start with a vault source, e.g. vault:hello.txt', 0],
    ['vault:', 'vault: needs a file name', 0],
    ['vault:a.txt extra', 'unexpected "extra" after the source', 12],
    ['vault:a.txt | upper | vault:b.txt', 'a vault source can only be the first step', 22],
    ['vault:a.txt | Upper', '"Upper" is not a valid app name', 14],
    ['vault:a.txt | upper 5', 'unexpected "5" (options look like --name value)', 20],
    ['vault:a.txt | upper --a 1 --a 2', '--a given twice', 26],
    ['vault:a.txt | upper --t "x', 'unclosed " quote', 24],
  ])('rejects %j', (input, message, position) => {
    try {
      parsePipeline(input);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ParseError);
      expect((err as ParseError).message).toBe(message);
      expect((err as ParseError).position).toBe(position);
    }
  });
});
