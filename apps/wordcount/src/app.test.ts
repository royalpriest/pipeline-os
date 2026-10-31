import { describe, expect, it } from 'vitest';
import { countWords } from './app.ts';

describe('countWords', () => {
  it('counts whitespace-separated words', () => {
    expect(countWords('hello world', false).count).toBe(2);
    expect(countWords('  spaced\tout\n\nwords  ', false).count).toBe(3);
    expect(countWords('', false).count).toBe(0);
  });

  it('carries state across chunks so split words count once', () => {
    const a = countWords('hel', false);
    const b = countWords('lo wor', a.inWord);
    const c = countWords('ld', b.inWord);
    expect(a.count + b.count + c.count).toBe(2);
  });
});
