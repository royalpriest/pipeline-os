import { connect } from '@pipeline-os/app-sdk';
import { MemoryBlobStore } from '@pipeline-os/vault';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '@pipeline-os/types';
import { externalizeBlobs, internalizeBlobs } from './blob-fields.ts';
import { testKernel } from './test-helpers.ts';

const app = (id: string, input: string, output: string, read: string[] = []): Manifest => ({
  id,
  version: '1.0.0',
  entry: './x.js',
  kind: 'worker',
  input,
  output,
  permissions: { read, network: false },
  runs: 'local',
});

/** Video → Transcript → Highlight[] already in the vault, as after transcribe | highlights. */
async function setup() {
  const t = await testKernel();
  const video = await t.vault.putBlob({ type: 'Video', name: 'stream.mp4' }, new Blob([new Uint8Array([1, 2, 3, 4, 5])]));
  const transcript = await t.vault.put({ type: 'Transcript', data: { segments: [] }, parents: [video.id] });
  const highlights = await t.vault.put({
    type: 'Highlight[]',
    name: 'best.highlights',
    data: [{ start: 1, end: 3, score: 0.9, title: 'Best bit' }],
    parents: [transcript.id],
  });
  // A stand-in for cut-shorts: reads the Video and emits a Clip holding part of it.
  t.kernel.registry.register(app('cutter', 'Highlight[]', 'Clip[]', ['Video']), {
    kind: 'inline',
    start: (port) => {
      const a = connect<unknown[], unknown>(port);
      a.onEnd(async () => {
        const { item, blob } = await a.readItem('Video');
        const bytes = new Uint8Array(await (blob as Blob).arrayBuffer());
        a.end([{ source: item.id, start: 1, end: 3, aspect: '9:16', title: item.name, mime: 'video/mp4', blob: new Blob([bytes.slice(1, 3)]) }]);
      });
    },
  });
  return { ...t, video, transcript, highlights };
}

describe('lineage-scoped reads (request-item)', () => {
  it("lets an app read the Video its input came from, and records it as a parent", async () => {
    const { kernel, video, highlights } = await setup();
    const r = await kernel.run('vault:best.highlights | cutter');
    if (!r.ok || !('output' in r)) throw new Error(JSON.stringify(r));
    expect(r.output.parents).toEqual([highlights.id, video.id]);
    expect(kernel.ps()[0]).toMatchObject({ reads: [highlights.id, video.id] });
    expect(kernel.ps()[0]?.log.some((l) => l.kind === 'read' && l.message === 'read Video stream.mp4')).toBe(true);
  });

  it('refuses types the manifest does not list in permissions.read', async () => {
    const { kernel } = await setup();
    kernel.registry.register(app('nosy', 'Highlight[]', 'Text'), {
      kind: 'inline',
      start: (port) => {
        const a = connect<unknown, string>(port);
        a.onEnd(async () => a.end(await a.readItem('Video').then(() => 'read it', (e: Error) => e.message)));
      },
    });
    const r = await kernel.run('vault:best.highlights | nosy');
    expect(r.ok && 'output' in r && r.output.data).toBe(
      "nosy may not read Video: it is not in the manifest's permissions.read",
    );
    expect(kernel.ps()[0]?.log.some((l) => l.kind === 'dropped' && l.message.includes('refused read of Video'))).toBe(true);
  });

  it("can't reach items outside its input's lineage", async () => {
    const { kernel, vault } = await setup();
    // Highlights with no Video behind them; another Video sits unrelated in the vault.
    await vault.put({ type: 'Highlight[]', name: 'orphan.highlights', data: [] });
    const r = await kernel.run('vault:orphan.highlights | cutter');
    expect(r).toMatchObject({ ok: false, error: 'there is no Video in the lineage of this step\'s input' });
  });
});

describe('files inside JSON outputs', () => {
  it('stores Clip blobs in blob storage, keeps blobRefs in the item, and hands Blobs back to the next app', async () => {
    const { kernel, vault } = await setup();
    kernel.registry.register(app('measure', 'Clip[]', 'Number'), {
      kind: 'inline',
      start: (port) => {
        const a = connect<{ blob?: Blob }[], number>(port);
        let total = 0;
        a.onInput((clips) => void (total += clips.reduce((n, c) => n + (c.blob?.size ?? -100), 0)));
        a.onEnd(() => a.end(total));
      },
    });

    // In one pipeline: the Blob flows straight through to the next step.
    const piped = await kernel.run('vault:best.highlights | cutter | measure');
    if (!piped.ok || !('output' in piped)) throw new Error(JSON.stringify(piped));
    expect(piped.output.data).toBe(2);

    // In the vault: a blobRef, no Blob, and the bytes in blob storage.
    const clips = piped.items[0];
    const stored = (clips?.data as { blobRef?: string; blob?: unknown }[])[0];
    expect(stored?.blob).toBeUndefined();
    expect(stored?.blobRef).toBe(`blobs/${clips?.id}/0`);
    expect([...new Uint8Array(await (await vault.blobs.read(stored?.blobRef as string)).arrayBuffer())]).toEqual([2, 3]);

    // Read back later as a source: the next app gets the Blob again.
    await vault.put({ type: 'Clip[]', name: 'saved.clips', data: clips?.data, parents: [clips?.id as string] });
    const again = await kernel.run('vault:saved.clips | measure');
    expect(again.ok && 'output' in again && again.output.data).toBe(2);
  });
});

describe('externalizeBlobs / internalizeBlobs', () => {
  it('round-trips nested blob fields without touching other data', async () => {
    const store = new MemoryBlobStore();
    const data = { list: [{ blob: new Blob(['a']), n: 1 }, { n: 2 }], note: 'x', blob: 'not a Blob' };
    const ext = await externalizeBlobs(data, 'blobs/item', (p, b) => store.write(p, b));
    expect(ext.written).toEqual(['blobs/item/0']);
    expect(ext.data).toEqual({ list: [{ blobRef: 'blobs/item/0', n: 1 }, { n: 2 }], note: 'x', blob: 'not a Blob' });
    // The input is not mutated (the same chunk still flows downstream with its Blob).
    expect(data.list[0]?.blob).toBeInstanceOf(Blob);

    const back = (await internalizeBlobs(ext.data, (p) => store.read(p))) as typeof data;
    expect(await (back.list[0]?.blob as Blob).text()).toBe('a');
    expect(back.list[1]).toEqual({ n: 2 });
  });
});
