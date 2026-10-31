import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryBlobStore } from './blobs.ts';
import { Vault } from './vault.ts';

let vault: Vault;
beforeEach(() => {
  vault = new Vault({ indexedDB: new IDBFactory(), IDBKeyRange, blobs: new MemoryBlobStore() });
});

const by = (app: string) => ({ app, version: '1.0.0', runId: `run-${app}` });

describe('vault', () => {
  it('puts, gets, resolves by name and lists newest first', async () => {
    const a = await vault.put({ type: 'Text', name: 'hello.txt', data: 'hello world', createdAt: 1 });
    const b = await vault.put({ type: 'Number', data: 2, parents: [a.id], producedBy: by('wordcount'), createdAt: 2 });
    expect(await vault.get(a.id)).toEqual(a);
    expect((await vault.resolve('vault:hello.txt'))?.id).toBe(a.id);
    expect((await vault.resolve(`vault:${b.id}`))?.id).toBe(b.id);
    expect(await vault.resolve('vault:missing.txt')).toBeUndefined();
    expect((await vault.list()).map((i) => i.id)).toEqual([b.id, a.id]);
    expect((await vault.list({ type: 'Text' })).map((i) => i.id)).toEqual([a.id]);
  });

  it('resolves a name to its newest version', async () => {
    await vault.put({ type: 'Text', name: 'n.txt', data: 'old', createdAt: 1 });
    await vault.put({ type: 'Text', name: 'n.txt', data: 'new', createdAt: 2 });
    expect((await vault.resolve('vault:n.txt'))?.data).toBe('new');
  });

  it('refuses dangling parents, duplicate ids and bad types', async () => {
    await expect(vault.put({ type: 'Text', parents: ['nope'] })).rejects.toThrow(/unknown parent/);
    const a = await vault.put({ type: 'Text', data: 'x' });
    await expect(vault.put({ id: a.id, type: 'Text' })).rejects.toThrow(/already exists/);
    await expect(vault.put({ type: 'not a type' })).rejects.toThrow(/invalid type/);
  });

  it('stores blobs out of line and reads them back', async () => {
    const item = await vault.putBlob({ type: 'Video', name: 'clip.mp4' }, new Blob([new Uint8Array([1, 2, 3])]));
    expect(item.blobRef).toBe(`blobs/${item.id}`);
    expect(item.data).toBeUndefined();
    const blob = await vault.readBlob(item);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('cleans up the blob when the item cannot be stored', async () => {
    const blobs = new MemoryBlobStore();
    const v = new Vault({ indexedDB: new IDBFactory(), IDBKeyRange, blobs });
    await expect(v.putBlob({ id: 'x', type: 'Video', parents: ['missing'] }, new Blob(['a']))).rejects.toThrow();
    await expect(blobs.read('blobs/x')).rejects.toThrow(/not found/);
  });
});

describe('vault lineage', () => {
  it('walks a linear pipeline both ways', async () => {
    const src = await vault.put({ type: 'Text', name: 'hello.txt', data: 'hello world' });
    const up = await vault.put({ type: 'Text', data: 'HELLO WORLD', parents: [src.id], producedBy: by('upper') });
    const wc = await vault.put({ type: 'Number', data: 2, parents: [up.id], producedBy: by('wordcount') });

    const fromResult = await vault.lineage(wc.id);
    expect(fromResult.ancestors.map((i) => i.id)).toEqual([up.id, src.id]);
    expect(fromResult.descendants).toEqual([]);
    expect(fromResult.edges).toEqual(
      expect.arrayContaining([
        { parent: src.id, child: up.id },
        { parent: up.id, child: wc.id },
      ]),
    );

    const fromSource = await vault.lineage(src.id);
    expect(fromSource.ancestors).toEqual([]);
    expect(fromSource.descendants.map((i) => i.id)).toEqual([up.id, wc.id]);
    expect(fromSource.descendants[1]?.producedBy).toEqual(by('wordcount'));
  });

  it('handles fan-out, fan-in and shared ancestors without duplicates', async () => {
    //      a
    //     / \
    //    b   c
    //     \ /
    //      d
    const a = await vault.put({ type: 'Text', data: 'a' });
    const b = await vault.put({ type: 'Text', data: 'b', parents: [a.id] });
    const c = await vault.put({ type: 'Text', data: 'c', parents: [a.id] });
    const d = await vault.put({ type: 'Text', data: 'd', parents: [b.id, c.id] });

    const up = await vault.lineage(d.id);
    expect(up.ancestors.map((i) => i.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(up.edges).toHaveLength(4);

    const down = await vault.lineage(a.id);
    expect(down.descendants.map((i) => i.id).sort()).toEqual([b.id, c.id, d.id].sort());
    expect(down.edges).toHaveLength(4);

    const mid = await vault.lineage(b.id);
    expect(mid.ancestors.map((i) => i.id)).toEqual([a.id]);
    expect(mid.descendants.map((i) => i.id)).toEqual([d.id]);
  });

  it('throws for unknown items', async () => {
    await expect(vault.lineage('nope')).rejects.toThrow(/unknown item/);
  });
});
