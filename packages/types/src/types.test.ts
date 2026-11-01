import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  ManifestSchema,
  PipelineSchema,
  TypeCatalogue,
  jsonSchemas,
  parseAppMessage,
  parseKernelMessage,
  parseTypeRef,
  validate,
  type Schema,
} from './index.ts';

const manifest = {
  id: 'cut-shorts',
  version: '1.2.0',
  entry: './index.html',
  kind: 'worker',
  input: 'Highlight[]',
  output: 'Clip[]',
  options: { aspect: { type: 'enum', values: ['9:16', '1:1'], default: '9:16' } },
  permissions: { read: ['Video'], network: false, maxMemoryMB: 1024 },
  runs: 'local',
};

const pipeline = {
  name: 'Stream to Shorts',
  steps: [
    { source: 'vault:stream.mp4' },
    { app: 'transcribe@^2' },
    { app: 'highlights@^1', options: { top: 5 } },
    { app: 'cut-shorts@^1', options: { aspect: '9:16' } },
    { app: 'caption@^3' },
  ],
};

describe('manifest schema', () => {
  it('accepts the reference manifest', () => {
    expect(validate(ManifestSchema, manifest).ok).toBe(true);
  });

  it('reports every problem with a path', () => {
    const r = validate(ManifestSchema, { ...manifest, version: '1.2', kind: 'plugin', extra: 1 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path).sort()).toEqual(['extra', 'kind', 'version']);
  });

  it('rejects unknown option types', () => {
    const r = validate(ManifestSchema, { ...manifest, options: { x: { type: 'color' } } });
    expect(r.ok).toBe(false);
  });
});

describe('pipeline schema', () => {
  it('accepts the reference pipeline', () => {
    expect(validate(PipelineSchema, pipeline).ok).toBe(true);
  });
  it('rejects empty pipelines and bad steps', () => {
    expect(validate(PipelineSchema, { steps: [] }).ok).toBe(false);
    expect(validate(PipelineSchema, { steps: [{ source: 'file.txt' }] }).ok).toBe(false);
    expect(validate(PipelineSchema, { steps: [{ app: 'Upper' }] }).ok).toBe(false);
  });
});

describe('protocol messages', () => {
  it('parses valid messages from both sides', () => {
    expect(parseAppMessage({ type: 'ready' }).ok).toBe(true);
    expect(parseAppMessage({ type: 'output', chunk: 'HI', done: false }).ok).toBe(true);
    expect(parseAppMessage({ type: 'output', done: true }).ok).toBe(true);
    expect(parseAppMessage({ type: 'progress', pct: 50, note: 'half' }).ok).toBe(true);
    expect(parseKernelMessage({ type: 'kill' }).ok).toBe(true);
    expect(
      parseKernelMessage({ type: 'init', runId: 'r1', options: {}, permissions: { read: [], network: false } }).ok,
    ).toBe(true);
  });

  it('drops unknown, malformed or direction-swapped messages', () => {
    expect(parseAppMessage({ type: 'hack' }).ok).toBe(false);
    expect(parseAppMessage('ready').ok).toBe(false);
    expect(parseAppMessage({ type: 'kill' }).ok).toBe(false);
    expect(parseAppMessage({ type: 'progress', pct: 150 }).ok).toBe(false);
    expect(parseAppMessage({ type: 'output', done: false }).ok).toBe(false);
    expect(parseAppMessage({ type: 'ready', extra: true }).ok).toBe(false);
    expect(parseKernelMessage({ type: 'ready' }).ok).toBe(false);
  });
});

describe('type catalogue', () => {
  const cat = new TypeCatalogue();

  it('parses type references', () => {
    expect(parseTypeRef('Highlight[]')).toEqual({ name: 'Highlight', array: true });
    expect(parseTypeRef('Transcript@1')).toEqual({ name: 'Transcript', major: 1, array: false });
    expect(parseTypeRef('lowercase')).toBeUndefined();
  });

  it('starts with the Phase 0 types', () => {
    expect(cat.list().map((t) => t.name)).toEqual(['Text', 'Number', 'Video', 'Transcript', 'Highlight', 'Clip', 'File']);
  });

  it('matches name, major and array-ness', () => {
    expect(cat.compatible('Text', 'Text')).toBe(true);
    expect(cat.compatible('Text@1', 'Text')).toBe(true);
    expect(cat.compatible('Text', 'Number')).toBe(false);
    expect(cat.compatible('Highlight', 'Highlight[]')).toBe(false);
    expect(cat.compatible('Text@2', 'Text@2')).toBe(false);
    expect(cat.compatible('Nope', 'Nope')).toBe(false);
  });

  it('checks chunks against the type', () => {
    expect(cat.checkChunk('Text', 'abc').ok).toBe(true);
    expect(cat.checkChunk('Number', '3').ok).toBe(false);
    expect(cat.checkChunk('Highlight[]', { start: 1, end: 2, score: 0.5 }).ok).toBe(true);
    expect(cat.checkChunk('Highlight[]', [{ start: 1, end: 2, score: 0.5 }, { start: 1 }]).ok).toBe(false);
    expect(cat.checkChunk('Video', new Uint8Array(2)).ok).toBe(true);
  });
});

describe('published JSON Schemas', () => {
  const schemas = jsonSchemas();

  it('are committed and up to date (run `pnpm schemas`)', () => {
    for (const [file, schema] of Object.entries(schemas)) {
      const onDisk = readFileSync(new URL(`../schemas/${file}`, import.meta.url), 'utf8');
      expect(JSON.parse(onDisk), file).toEqual(schema);
    }
  });

  // The generated JSON Schema must agree with the runtime validator.
  const ajv = new Ajv2020({ strict: false });
  const agree = (schema: Schema<unknown>, file: string, samples: unknown[]) => {
    const check = ajv.compile(schemas[file] as object);
    for (const s of samples) expect(check(s), JSON.stringify(s)).toBe(validate(schema, s).ok);
  };

  it('agree with the runtime validators', () => {
    agree(ManifestSchema, 'manifest.schema.json', [
      manifest,
      { ...manifest, kind: 'plugin' },
      { ...manifest, version: 'x' },
      { ...manifest, permissions: { read: [] } },
      { ...manifest, bogus: 1 },
    ]);
    agree(PipelineSchema, 'pipeline.schema.json', [pipeline, { steps: [] }, { steps: [{ source: 'x' }] }]);
  });
});
