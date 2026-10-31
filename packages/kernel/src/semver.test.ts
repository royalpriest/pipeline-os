import { describe, expect, it } from 'vitest';
import { maxSatisfying, satisfies, validRange } from './semver.ts';

describe('semver', () => {
  it.each([
    ['1.2.3', '1.2.3', true],
    ['1.2.4', '1.2.3', false],
    ['1.9.0', '^1', true],
    ['2.0.0', '^1', false],
    ['1.2.9', '^1.2.3', true],
    ['1.2.2', '^1.2.3', false],
    ['0.2.5', '^0.2.3', true],
    ['0.3.0', '^0.2.3', false],
    ['0.0.4', '^0.0.3', false],
    ['1.2.9', '~1.2', true],
    ['1.3.0', '~1.2', false],
    ['1.9.0', '~1', true],
    ['1.4.0', '1', true],
    ['1.4.0', '1.x', true],
    ['1.4.7', '1.4', true],
    ['3.0.0', '*', true],
    ['3.0.0', '', true],
    ['2.0.0-beta.1', '^2', false],
    ['2.0.0-beta.1', '2.0.0-beta.1', true],
    ['nope', '^1', false],
  ])('%s satisfies %j: %s', (v, r, expected) => {
    expect(satisfies(v, r)).toBe(expected);
  });

  it('picks the highest match', () => {
    expect(maxSatisfying(['1.0.0', '1.10.0', '1.9.0', '2.0.0'], '^1')).toBe('1.10.0');
    expect(maxSatisfying(['1.0.0'], '^2')).toBeUndefined();
  });

  it('validates ranges', () => {
    expect(validRange('^1.2')).toBe(true);
    expect(validRange('>=1 <2')).toBe(false);
    expect(validRange('banana')).toBe(false);
  });
});
