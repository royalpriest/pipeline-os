import { describe, expect, it } from 'vitest';
import { highlights } from '@pipeline-os/app-highlights';
import highlightsManifest from '@pipeline-os/app-highlights/pipe.json' with { type: 'json' };
import { testKernel } from './test-helpers.ts';

// transcribe → highlights, with the Transcript already in the vault.
async function setup() {
  const t = await testKernel();
  t.kernel.registry.register(highlightsManifest, { kind: 'inline', start: highlights });
  const segments = [
    { start: 0, end: 10, text: 'um hi everyone uh welcome back' },
    { start: 10, end: 20, text: "Here's why your bread comes out dense." },
    { start: 20, end: 32, text: 'The secret is a longer proof! It makes a massive difference.' },
    { start: 32, end: 45, text: 'okay so yeah um anyway' },
  ];
  const transcript = await t.vault.put({ type: 'Transcript', name: 'stream.transcript', data: { language: 'en', segments } });
  return { ...t, transcript };
}

describe('highlights through the kernel', () => {
  it('turns a Transcript into ranked Highlight[] with lineage, coercing text-shell options', async () => {
    const { kernel, transcript } = await setup();
    const r = await kernel.run('vault:stream.transcript | highlights --top 1 --min 10 --max 25');
    if (!r.ok || !('output' in r)) throw new Error(JSON.stringify(r));
    expect(r.output.type).toBe('Highlight[]');
    expect(r.output.parents).toEqual([transcript.id]);
    expect(r.output.producedBy).toMatchObject({ app: 'highlights', version: '1.0.0' });
    expect(r.output.data).toEqual([
      expect.objectContaining({ start: 10, end: 32, title: "Here's why your bread comes out dense." }),
    ]);
  });

  it('is refused before running when fed text instead of a transcript', async () => {
    const { kernel } = await setup();
    expect(await kernel.check('vault:hello.txt | highlights')).toEqual({
      ok: false,
      errors: ['step 2 (highlights@1.0.0) takes Transcript, but step 1 (vault:hello.txt) outputs Text'],
    });
    expect(await kernel.check('vault:stream.transcript | highlights --top 0')).toEqual({
      ok: false,
      errors: ['step 2 (highlights@1.0.0): --top: must be at least 1'],
    });
  });
});
