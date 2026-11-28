import { describe, expect, it } from 'vitest';
import { elapsed } from './elapsed.ts';

describe('elapsed', () => {
  it('formats seconds as m:ss', () => {
    expect(elapsed(0)).toBe('0:00');
    expect(elapsed(4_600)).toBe('0:05');
    expect(elapsed(754_000)).toBe('12:34');
  });
  it('adds hours past 60 minutes', () => {
    expect(elapsed(3_723_000)).toBe('1:02:03');
  });
  it('never goes negative', () => {
    expect(elapsed(-500)).toBe('0:00');
  });
});
