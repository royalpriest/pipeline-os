import { describe, expect, it } from 'vitest';
import type { Manifest, Pipeline, VaultItem } from '@pipeline-os/types';
import { PermissionManager } from './permissions.ts';
import { ManifestError, Registry, coerceOption } from './registry.ts';
import { manifests } from './test-helpers.ts';

const noop = { kind: 'inline', start: () => undefined } as const;

const app = (id: string, input: string, output: string, extra: Partial<Manifest> = {}): Manifest => ({
  id,
  version: '1.0.0',
  entry: './index.js',
  kind: 'worker',
  input,
  output,
  permissions: { read: [], network: false },
  runs: 'local',
  ...extra,
});

const items: Record<string, VaultItem> = {
  'hello.txt': { id: 'h', type: 'Text', name: 'hello.txt', data: 'hi', parents: [], createdAt: 0 },
  'stream.mp4': { id: 'v', type: 'Video', name: 'stream.mp4', blobRef: 'blobs/v', parents: [], createdAt: 0 },
};
const ctx = { resolveSource: async (ref: string) => items[ref.slice('vault:'.length)] };

function registry() {
  const r = new Registry();
  r.register(manifests.upper, noop);
  r.register(manifests.wordcount, noop);
  r.register(manifests.sleep, noop);
  return r;
}

const errorsOf = async (r: Registry, p: Pipeline, c = ctx) => {
  const res = await r.check(p, c);
  return res.ok ? [] : res.errors;
};

describe('registry: manifests', () => {
  it('loads the first-party manifests', () => {
    expect(registry().list().map((e) => e.manifest.id)).toEqual(['upper', 'wordcount', 'sleep']);
  });

  it('rejects invalid manifests with every problem', () => {
    const r = new Registry();
    expect(() => r.register({ id: 'X' }, noop)).toThrow(ManifestError);
    expect(() => r.register(app('a', 'Txt', 'Text'), noop)).toThrow(/input: unknown type "Txt"/);
    expect(() => r.register(app('a', 'Text', 'Text@9'), noop)).toThrow(/Text@9 is not in the catalogue/);
    expect(() =>
      r.register(app('a', 'Text', 'Text', { options: { n: { type: 'number', default: 0, min: 1 } } }), noop),
    ).toThrow(/options.n.default: must be at least 1/);
  });

  it('refuses to register the same version twice', () => {
    const r = registry();
    expect(() => r.register(manifests.upper, noop)).toThrow(/already registered/);
  });

  it('resolves version ranges to the newest match', () => {
    const r = new Registry();
    for (const v of ['1.0.0', '1.4.2', '2.0.0', '2.1.0-beta.1'])
      r.register(app('cap', 'Text', 'Text', { version: v }), noop);
    expect(r.resolve('cap')?.manifest.version).toBe('2.0.0');
    expect(r.resolve('cap@^1')?.manifest.version).toBe('1.4.2');
    expect(r.resolve('cap@~1.0')?.manifest.version).toBe('1.0.0');
    expect(r.resolve('cap@2.1.0-beta.1')?.manifest.version).toBe('2.1.0-beta.1');
    expect(r.resolve('cap@^3')).toBeUndefined();
    expect(r.resolve('nope')).toBeUndefined();
  });
});

describe('registry: pipeline type checking', () => {
  it('accepts a well-typed pipeline and returns a plan with types and defaults', async () => {
    const res = await registry().check(
      { steps: [{ source: 'vault:hello.txt' }, { app: 'sleep@^1' }, { app: 'upper' }, { app: 'wordcount@1.0.0' }] },
      ctx,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.source.item.id).toBe('h');
    expect(res.plan.apps.map((a) => `${a.inputType}→${a.outputType}`)).toEqual(['Text→Text', 'Text→Text', 'Text→Number']);
    expect(res.plan.apps[0]?.options).toEqual({ ms: 10000 });
  });

  it('refuses a type mismatch and names both sides', async () => {
    expect(
      await errorsOf(registry(), { steps: [{ source: 'vault:hello.txt' }, { app: 'wordcount' }, { app: 'upper' }] }),
    ).toEqual(['step 3 (upper@1.0.0) takes Text, but step 2 (wordcount@1.0.0) outputs Number']);
  });

  it('checks the source type too', async () => {
    expect(await errorsOf(registry(), { steps: [{ source: 'vault:stream.mp4' }, { app: 'upper' }] })).toEqual([
      'step 2 (upper@1.0.0) takes Text, but step 1 (vault:stream.mp4) outputs Video',
    ]);
  });

  it('distinguishes arrays from single values', async () => {
    const r = new Registry();
    r.register(app('transcribe', 'Video', 'Transcript'), noop);
    r.register(app('highlights', 'Transcript', 'Highlight[]'), noop);
    r.register(app('one', 'Highlight', 'Clip'), noop);
    r.register(app('cut-shorts', 'Highlight[]', 'Clip[]'), noop);
    const ok = await r.check(
      { steps: [{ source: 'vault:stream.mp4' }, { app: 'transcribe' }, { app: 'highlights' }, { app: 'cut-shorts' }] },
      ctx,
    );
    expect(ok.ok).toBe(true);
    expect(
      await errorsOf(r, { steps: [{ source: 'vault:stream.mp4' }, { app: 'transcribe' }, { app: 'highlights' }, { app: 'one' }] }),
    ).toEqual(['step 4 (one@1.0.0) takes Highlight, but step 3 (highlights@1.0.0) outputs Highlight[]']);
  });

  it('collects every error in one pass', async () => {
    const errors = await errorsOf(registry(), {
      steps: [
        { source: 'vault:missing.txt' },
        { app: 'upper', options: { loud: true } },
        { app: 'nope' },
        { app: 'wordcount@^7' },
        { app: 'sleep', options: { ms: 'soon' } },
      ],
    });
    expect(errors).toEqual([
      'step 1: vault:missing.txt is not in the vault',
      'step 2 (upper@1.0.0): unknown option --loud (it takes no options)',
      'step 3: unknown app "nope"',
      'step 4: no version of wordcount matches ^7 (have 1.0.0)',
      'step 5 (sleep@1.0.0): --ms: expected a number, got "soon"',
    ]);
  });

  it('requires a leading source and at least one app', async () => {
    const r = registry();
    expect(await errorsOf(r, { steps: [{ app: 'upper' }] })).toEqual(['step 1 must be a vault source, e.g. vault:hello.txt']);
    expect(await errorsOf(r, { steps: [{ source: 'vault:hello.txt' }] })).toEqual(['the pipeline has no apps to run']);
    expect(await errorsOf(r, { steps: [{ source: 'vault:hello.txt' }, { source: 'vault:hello.txt' }] })).toEqual([
      'step 2: a vault source can only be the first step',
    ]);
    expect(await errorsOf(r, { steps: [] } as Pipeline)).toEqual([
      'invalid pipeline: steps: must have at least 1 items',
    ]);
  });

  it('refuses network apps unless granted, and iframe/cloud apps for now', async () => {
    const r = new Registry();
    r.register(app('net', 'Text', 'Text', { permissions: { read: [], network: true } }), noop);
    r.register(app('ui', 'Text', 'Text', { kind: 'iframe' }), noop);
    r.register(app('remote', 'Text', 'Text', { runs: 'cloud' }), noop);
    const permissions = new PermissionManager();
    const p = { steps: [{ source: 'vault:hello.txt' }, { app: 'net' }, { app: 'ui' }, { app: 'remote' }] };
    expect(await errorsOf(r, p, { ...ctx, permissions } as typeof ctx)).toEqual([
      'step 2 (net@1.0.0): net@1.0.0 asks for network access, which is off by default and has not been granted',
      'step 3 (ui@1.0.0): iframe apps are not supported yet',
      'step 4 (remote@1.0.0): cloud steps are opt-in and not available yet',
    ]);
    permissions.grantNetwork('net');
    expect((await errorsOf(r, p, { ...ctx, permissions } as typeof ctx))[0]).toMatch(/^step 3/);
  });
});

describe('registry: option coercion', () => {
  it('coerces text-shell strings by option type', () => {
    expect(coerceOption({ type: 'number' }, '5')).toEqual({ ok: true, value: 5 });
    expect(coerceOption({ type: 'number' }, 5)).toEqual({ ok: true, value: 5 });
    expect(coerceOption({ type: 'number', integer: true }, '1.5').ok).toBe(false);
    expect(coerceOption({ type: 'number' }, '').ok).toBe(false);
    expect(coerceOption({ type: 'boolean' }, true)).toEqual({ ok: true, value: true });
    expect(coerceOption({ type: 'boolean' }, 'false')).toEqual({ ok: true, value: false });
    expect(coerceOption({ type: 'enum', values: ['9:16', '1:1'] }, '1:1')).toEqual({ ok: true, value: '1:1' });
    expect(coerceOption({ type: 'enum', values: ['9:16', '1:1'] }, '4:3').ok).toBe(false);
    expect(coerceOption({ type: 'string' }, 'x')).toEqual({ ok: true, value: 'x' });
  });
});
