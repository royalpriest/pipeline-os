import { connect } from '@pipeline-os/app-sdk';
import { MemoryBlobStore } from '@pipeline-os/vault';
import { describe, expect, it, vi } from 'vitest';
import type { Asset, Manifest } from '@pipeline-os/types';
import { AssetStore, sha256Hex } from './assets.ts';
import { testKernel, waitFor } from './test-helpers.ts';

const bytes = new TextEncoder().encode('pretend these are model weights');
const asset = async (data: Uint8Array = bytes): Promise<Asset> => ({
  url: 'https://models.example/w.onnx',
  sha256: await sha256Hex(data.slice().buffer),
  bytes: data.byteLength,
});

/** A fetch that serves `data` in small pieces and counts calls. */
function fakeFetch(data: Uint8Array, opts: { status?: number; hang?: boolean } = {}) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (opts.hang) {
          await new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
          );
        }
        for (let i = 0; i < data.length; i += 8) c.enqueue(data.slice(i, i + 8));
        c.close();
      },
    });
    return new Response(body, { status: opts.status ?? 200 });
  });
}

describe('AssetStore', () => {
  it('downloads, verifies, caches by hash and reports progress', async () => {
    const blobs = new MemoryBlobStore();
    const fetch = fakeFetch(bytes);
    const store = new AssetStore(blobs, { fetch });
    const a = await asset();
    const progress: number[] = [];
    const blob = await store.get('w', a, { onProgress: (p) => progress.push(p.loaded) });
    expect(new TextDecoder().decode(await blob.arrayBuffer())).toBe('pretend these are model weights');
    expect(progress.at(-1)).toBe(bytes.byteLength);
    expect((await blobs.read(`assets/${a.sha256}`)).size).toBe(bytes.byteLength);

    await store.get('w', a);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('shares one download between concurrent requests', async () => {
    const fetch = fakeFetch(bytes);
    const store = new AssetStore(new MemoryBlobStore(), { fetch });
    const a = await asset();
    await Promise.all([store.get('w', a), store.get('w', a)]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('refuses tampered, truncated or oversized files and caches nothing', async () => {
    const blobs = new MemoryBlobStore();
    const a = await asset();
    const tampered = new Uint8Array(bytes);
    tampered[0] = 0;
    await expect(new AssetStore(blobs, { fetch: fakeFetch(tampered) }).get('w', a)).rejects.toThrow(/failed its integrity check/);
    await expect(new AssetStore(blobs, { fetch: fakeFetch(bytes.slice(1)) }).get('w', a)).rejects.toThrow(/but the manifest pins/);
    await expect(
      new AssetStore(blobs, { fetch: fakeFetch(new Uint8Array([...bytes, 1, 2])) }).get('w', a),
    ).rejects.toThrow(/larger than/);
    await expect(new AssetStore(blobs, { fetch: fakeFetch(bytes, { status: 404 }) }).get('w', a)).rejects.toThrow(/HTTP 404/);
    await expect(blobs.read(`assets/${a.sha256}`)).rejects.toThrow();
  });

  it('resolves relative URLs against the base', async () => {
    const fetch = fakeFetch(bytes);
    const store = new AssetStore(new MemoryBlobStore(), { fetch, baseUrl: 'http://localhost:5173/' });
    await store.get('w', { ...(await asset()), url: '/vendor/w.onnx' });
    expect(fetch.mock.calls[0]?.[0]).toBe('http://localhost:5173/vendor/w.onnx');
  });
});

const assetApp = (assets: Record<string, Asset>): Manifest => ({
  id: 'model-user',
  version: '1.0.0',
  entry: './x.js',
  kind: 'worker',
  input: 'Text',
  output: 'Text',
  permissions: { read: [], network: false },
  runs: 'local',
  assets,
});

describe('runtime: assets', () => {
  it('fetches assets before launch and hands them to the app as Blobs', async () => {
    const { kernel } = await testKernel({ fetch: fakeFetch(bytes) });
    kernel.registry.register(assetApp({ weights: await asset() }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(async () => app.end(await (app.assets.weights as Blob).text()));
      },
    });
    const r = await kernel.run('vault:hello.txt | model-user');
    expect(r.ok && 'output' in r && r.output.data).toBe('pretend these are model weights');
    expect(kernel.ps()[0]?.log.some((l) => l.message === 'assets ready: weights')).toBe(true);
  });

  it('fails the step when an asset fails its check, without launching the app', async () => {
    const { kernel } = await testKernel({ fetch: fakeFetch(bytes.slice(0, 4)) });
    const start = vi.fn();
    kernel.registry.register(assetApp({ weights: await asset() }), { kind: 'inline', start });
    const r = await kernel.run('vault:hello.txt | model-user');
    expect(r).toMatchObject({ ok: false, status: 'failed' });
    expect(r.ok === false && 'error' in r && r.error).toMatch(/^could not load assets: weights is 4 bytes/);
    expect(start).not.toHaveBeenCalled();
  });

  it('kill during a download aborts it', async () => {
    const fetch = fakeFetch(bytes, { hang: true });
    const { kernel } = await testKernel({ fetch });
    kernel.registry.register(assetApp({ weights: await asset() }), { kind: 'inline', start: vi.fn() });
    const s = await kernel.start('vault:hello.txt | model-user');
    if (!s.ok) throw new Error(s.errors.join());
    await waitFor(() => fetch.mock.calls.length === 1);
    kernel.kill(s.runIds[0] as string);
    expect(await s.done).toMatchObject({ ok: false, status: 'killed' });
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});

describe('runtime: on-request assets', () => {
  it('downloads a request asset only when the app asks for it', async () => {
    const fetch = fakeFetch(bytes);
    const { kernel } = await testKernel({ fetch });
    kernel.registry.register(assetApp({ gpu: { ...(await asset()), load: 'request' } }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(async () => app.end(await (await app.asset('gpu')).text()));
      },
    });
    const r = await kernel.run('vault:hello.txt | model-user');
    expect(r.ok && 'output' in r && r.output.data).toBe('pretend these are model weights');
    expect(fetch).toHaveBeenCalledOnce();
    expect(kernel.ps()[0]?.log.some((l) => l.message === 'asset ready: gpu')).toBe(true);
  });

  it('does not fetch request assets the app never asks for', async () => {
    const fetch = fakeFetch(bytes);
    const { kernel } = await testKernel({ fetch });
    kernel.registry.register(assetApp({ gpu: { ...(await asset()), load: 'request' } }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(() => app.end('cpu path'));
      },
    });
    const r = await kernel.run('vault:hello.txt | model-user');
    expect(r.ok).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses names the manifest does not list, and reports failed downloads to the app', async () => {
    const tampered = new Uint8Array(bytes);
    tampered[0] = 0;
    const { kernel } = await testKernel({ fetch: fakeFetch(tampered) });
    kernel.registry.register(assetApp({ gpu: { ...(await asset()), load: 'request' } }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(async () => {
          const errors = await Promise.all(
            ['https://evil.example/x', 'gpu'].map((n) => app.asset(n).then(() => 'ok', (e: Error) => e.message)),
          );
          app.end(errors.join(' | '));
        });
      },
    });
    const r = await kernel.run('vault:hello.txt | model-user');
    expect(r.ok && 'output' in r && r.output.data).toMatch(
      /^model-user has no asset named "https:\/\/evil.example\/x" \| gpu failed its integrity check/,
    );
    expect(kernel.ps()[0]?.log.some((l) => l.kind === 'dropped' && l.message.includes('unknown asset'))).toBe(true);
  });

  it('serves a second request from the cache', async () => {
    const fetch = fakeFetch(bytes);
    const { kernel } = await testKernel({ fetch });
    kernel.registry.register(assetApp({ gpu: { ...(await asset()), load: 'request' } }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(async () => app.end(String((await app.asset('gpu')).size)));
      },
    });
    await kernel.run('vault:hello.txt | model-user');
    await kernel.run('vault:hello.txt | model-user');
    expect(fetch).toHaveBeenCalledOnce();
  });
});
