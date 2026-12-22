import { describe, expect, it } from 'vitest';
import type { AppEntry } from '@pipeline-os/kernel';
import { cablePath, cablesFor, knobAngle, knobsFor, mismatches, sketchModules, typeClass } from './rack.ts';

describe('typeClass', () => {
  it('names a colour per catalogue type, arrays like their element', () => {
    expect(typeClass('Video')).toBe('video');
    expect(typeClass('Highlight[]')).toBe('highlight');
    expect(typeClass('Clip[]')).toBe('clip');
    expect(typeClass('Number')).toBe('number');
    expect(typeClass('Spreadsheet')).toBe('other');
  });
});

describe('knobs', () => {
  it('points enums from first to last value', () => {
    const def = { type: 'enum', values: ['9:16', '1:1', '16:9'] } as const;
    expect(knobAngle({ ...def, values: [...def.values] }, '9:16')).toBe(-135);
    expect(knobAngle({ ...def, values: [...def.values] }, '1:1')).toBe(0);
    expect(knobAngle({ ...def, values: [...def.values] }, '16:9')).toBe(135);
  });

  it('uses a number range when there is one, else centres the default', () => {
    expect(knobAngle({ type: 'number', min: 0, max: 10 }, 5)).toBe(0);
    expect(knobAngle({ type: 'number', min: 0, max: 10 }, 99)).toBe(135);
    expect(knobAngle({ type: 'number', default: 5 }, 5)).toBe(0);
    expect(knobAngle({ type: 'number', default: 5 }, 0)).toBe(-135);
  });

  it('shows the given value, else the default, for the first three options', () => {
    const knobs = knobsFor(
      {
        top: { type: 'number', default: 5 },
        min: { type: 'number', default: 15 },
        max: { type: 'number', default: 60 },
        extra: { type: 'boolean', default: true },
      },
      { top: 3 },
    );
    expect(knobs.map((k) => `${k.name}=${k.label}`)).toEqual(['top=3', 'min=15', 'max=60']);
  });
});

describe('cables', () => {
  it('sags below the jacks in a row and loops right in a column', () => {
    expect(cablePath({ x: 0, y: 10 }, { x: 100, y: 10 }, 'row')).toBe('M0 10 C 6 46, 94 46, 100 10');
    expect(cablePath({ x: 50, y: 0 }, { x: 50, y: 100 }, 'column')).toBe('M50 0 C 70 6, 70 94, 50 100');
  });

  it('lights the cables into and out of the hovered module', () => {
    expect(cablesFor(0, 4)).toEqual([0]);
    expect(cablesFor(2, 4)).toEqual([1, 2]);
    expect(cablesFor(3, 4)).toEqual([2]);
  });
});

describe('sketchModules', () => {
  const entry = (id: string, input: string, output: string) =>
    ({ manifest: { id, version: '1.0.0', input, output, options: {} } }) as unknown as AppEntry;
  const apps: Record<string, AppEntry> = { wordcount: entry('wordcount', 'Text', 'Number'), upper: entry('upper', 'Text', 'Text') };

  it('draws a refused patch and finds the cable that does not fit', () => {
    const mods = sketchModules(
      { name: 'x', steps: [{ source: 'vault:hello.txt' }, { app: 'wordcount' }, { app: 'upper' }] },
      { name: 'hello.txt', type: 'Text' },
      (spec) => apps[spec],
    );
    expect(mods.map((m) => `${m.inType ?? ''}>${m.outType}`)).toEqual(['>Text', 'Text>Number', 'Text>Text']);
    expect(mismatches(mods)).toEqual([1]);
  });

  it('keeps unknown apps, with unknown types that are not flagged as a mismatch', () => {
    const mods = sketchModules({ name: 'x', steps: [{ source: 'vault:a' }, { app: 'nope' }] }, {}, () => undefined);
    expect(mods[1]).toMatchObject({ title: 'nope', serial: 'nope (not installed)', inType: '?' });
    expect(mismatches(mods)).toEqual([]);
  });
});
