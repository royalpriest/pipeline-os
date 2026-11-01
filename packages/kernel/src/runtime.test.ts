import { connect } from '@pipeline-os/app-sdk';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '@pipeline-os/types';
import { testKernel, waitFor } from './test-helpers.ts';

const textApp = (id: string, extra: Partial<Manifest> = {}): Manifest => ({
  id,
  version: '1.0.0',
  entry: './x.js',
  kind: 'worker',
  input: 'Text',
  output: 'Text',
  permissions: { read: [], network: false },
  runs: 'local',
  ...extra,
});

describe('runtime: end to end', () => {
  it('vault:hello.txt | upper | wordcount returns the word count', async () => {
    const { kernel } = await testKernel();
    const r = await kernel.run('vault:hello.txt | upper | wordcount');
    expect(r.ok).toBe(true);
    if (!r.ok || !('output' in r)) return;
    expect(r.output.type).toBe('Number');
    expect(r.output.data).toBe(6);
    expect(r.items.map((i) => i.data)).toEqual(['HELLO WORLD, THIS IS PIPELINE OS\n', 6]);
  });

  it('records lineage with app versions: hello.txt → upper → wordcount', async () => {
    const { kernel, vault, hello } = await testKernel();
    const r = await kernel.run('vault:hello.txt | upper | wordcount');
    if (!r.ok || !('output' in r)) throw new Error('run failed');
    const [up, wc] = r.items;
    expect(up?.parents).toEqual([hello.id]);
    expect(up?.producedBy).toMatchObject({ app: 'upper', version: '1.0.0' });
    expect(wc?.parents).toEqual([up?.id]);
    expect(wc?.producedBy).toMatchObject({ app: 'wordcount', version: '1.0.0' });

    const lineage = await vault.lineage(r.output.id);
    expect(lineage.ancestors.map((i) => i.id)).toEqual([up?.id, hello.id]);
    // producedBy.runId ties the item back to its ps entry.
    const proc = kernel.processes.get(wc?.producedBy?.runId as string);
    expect(proc).toMatchObject({ app: 'wordcount', status: 'done', reads: [up?.id], writes: [wc?.id] });
  });

  it('streams in chunks and counts words split across chunk boundaries', async () => {
    const { kernel, vault } = await testKernel({ sourceChunkSize: 3 });
    await vault.put({ type: 'Text', name: 'long.txt', data: 'one two  three\nfour five six seven' });
    const r = await kernel.run('vault:long.txt | upper | wordcount');
    if (!r.ok || !('output' in r)) throw new Error('run failed');
    expect(r.output.data).toBe(7);
    const upper = kernel.ps().find((p) => p.app === 'upper');
    expect(upper?.chunksIn).toBe(12);
    expect(upper?.chunksOut).toBe(12);
    expect(r.items[0]?.data).toBe('ONE TWO  THREE\nFOUR FIVE SIX SEVEN');
  });

  it('handles empty input', async () => {
    const { kernel, vault } = await testKernel();
    await vault.put({ type: 'Text', name: 'empty.txt', data: '' });
    const r = await kernel.run('vault:empty.txt | upper | wordcount');
    expect(r.ok && 'output' in r && r.output.data).toBe(0);
  });

  it('passes coerced options to the app', async () => {
    const { kernel } = await testKernel();
    const r = await kernel.run('vault:hello.txt | sleep --ms 20 | wordcount');
    expect(r.ok && 'output' in r && r.output.data).toBe(6);
  });
});

describe('runtime: refusing before running', () => {
  it('refuses vault:hello.txt | wordcount | upper with a clear type error and starts nothing', async () => {
    const { kernel, vault } = await testKernel();
    const before = (await vault.list()).length;
    const r = await kernel.start('vault:hello.txt | wordcount | upper');
    expect(r).toEqual({
      ok: false,
      errors: ['step 3 (upper@1.0.0) takes Text, but step 2 (wordcount@1.0.0) outputs Number'],
    });
    expect(kernel.ps()).toHaveLength(0);
    expect(await vault.list()).toHaveLength(before);
  });

  it('reports syntax errors with a column', async () => {
    const { kernel } = await testKernel();
    expect(await kernel.check('vault:hello.txt | | upper')).toEqual({
      ok: false,
      errors: ['syntax error at column 17: missing app after |'],
    });
  });
});

describe('runtime: kill, failures and timeouts', () => {
  it('kill stops a long-running step and marks it killed in ps', async () => {
    const { kernel } = await testKernel();
    const started = await kernel.start('vault:hello.txt | sleep --ms 60000 | wordcount');
    if (!started.ok) throw new Error(started.errors.join());
    const [sleepId, wcId] = started.runIds as [string, string];
    await waitFor(() => (kernel.processes.get(sleepId)?.progress?.pct ?? -1) >= 0);
    expect(kernel.processes.get(sleepId)?.status).toBe('running');

    expect(kernel.kill(sleepId)).toBe(true);
    const r = await started.done;
    expect(r).toMatchObject({ ok: false, status: 'killed', step: 2, error: 'killed by user' });
    expect(kernel.processes.get(sleepId)).toMatchObject({ status: 'killed', error: 'killed by user' });
    expect(kernel.processes.get(wcId)?.status).toBe('cancelled');
    expect(kernel.kill(sleepId)).toBe(false);
  });

  it('kill reaches the app (its abort signal fires)', async () => {
    const { kernel } = await testKernel();
    let aborted = false;
    kernel.registry.register(textApp('hang'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onKill(() => (aborted = true));
      },
    });
    const s = await kernel.start('vault:hello.txt | hang');
    if (!s.ok) throw new Error();
    await waitFor(() => kernel.processes.get(s.runIds[0] as string)?.status === 'running');
    kernel.kill(s.runIds[0] as string);
    await s.done;
    await waitFor(() => aborted);
  });

  it('an app error fails its step and cancels the others', async () => {
    const { kernel } = await testKernel();
    kernel.registry.register(textApp('boom'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onInput(() => {
          throw new Error('kaboom');
        });
      },
    });
    const r = await kernel.run('vault:hello.txt | upper | boom | wordcount');
    expect(r).toMatchObject({ ok: false, status: 'failed', step: 3, error: 'kaboom' });
    const statuses = Object.fromEntries(kernel.ps().map((p) => [p.app, p.status]));
    expect(statuses).toEqual({ upper: 'done', boom: 'failed', wordcount: 'cancelled' });
  });

  it('fails a step that emits output of the wrong type', async () => {
    const { kernel } = await testKernel();
    kernel.registry.register(textApp('liar'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, unknown>(port);
        app.onEnd(() => app.end(42));
      },
    });
    const r = await kernel.run('vault:hello.txt | liar');
    expect(r).toMatchObject({ ok: false, status: 'failed' });
    expect(r.ok === false && 'error' in r && r.error).toMatch(/emitted bad output: chunk is not a valid Text/);
  });

  it('drops and logs malformed messages without failing', async () => {
    const { kernel } = await testKernel();
    kernel.registry.register(textApp('noisy'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onEnd(() => {
          port.postMessage({ type: 'telemetry', secret: 'x' });
          port.postMessage({ type: 'progress', pct: 'lots' });
          app.end('ok');
        });
      },
    });
    const r = await kernel.run('vault:hello.txt | noisy');
    expect(r.ok && 'output' in r && r.output.data).toBe('ok');
    const dropped = kernel.ps()[0]?.log.filter((l) => l.kind === 'dropped') ?? [];
    expect(dropped.map((d) => d.message)).toEqual([
      'malformed message: type: unknown type "telemetry"',
      'malformed message: pct: expected finite number, got string',
    ]);
  });

  it('times out a step that goes quiet', async () => {
    const { kernel } = await testKernel({ idleTimeoutMs: 50 });
    // sleep reports progress every 250 ms for a 5 s sleep: too quiet.
    const r = await kernel.run('vault:hello.txt | sleep --ms 5000');
    expect(r).toMatchObject({ ok: false, status: 'failed', error: 'no progress for 50ms' });
  });

  it('lets a long step run as long as it reports progress', async () => {
    const { kernel } = await testKernel({ idleTimeoutMs: 150 });
    // 400 ms total, progress every 20 ms.
    const r = await kernel.run('vault:hello.txt | sleep --ms 400 | wordcount');
    expect(r.ok && 'output' in r && r.output.data).toBe(6);
  });

  it('times out an app that never says ready', async () => {
    const { kernel } = await testKernel({ readyTimeoutMs: 30 });
    kernel.registry.register(textApp('mute'), { kind: 'inline', start: () => undefined });
    const r = await kernel.run('vault:hello.txt | mute');
    expect(r).toMatchObject({ ok: false, error: 'did not answer init within 30ms' });
  });

  it('a step may finish before its upstream; its item still gets the right parent', async () => {
    const { kernel } = await testKernel();
    // `drip` emits one chunk, then keeps running for a while.
    kernel.registry.register(textApp('drip'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onInput((c) => app.emit(c));
        app.onEnd(() => new Promise<void>((r) => setTimeout(r, 50)).then(() => app.end()));
      },
    });
    // `head` ends as soon as it sees anything.
    kernel.registry.register(textApp('head'), {
      kind: 'inline',
      start: (port) => {
        const app = connect<string, string>(port);
        app.onInput(() => app.end('first!'));
      },
    });
    const r = await kernel.run('vault:hello.txt | drip | head');
    if (!r.ok || !('output' in r)) throw new Error(JSON.stringify(r));
    expect(r.output.data).toBe('first!');
    expect(r.output.parents).toEqual([r.items[0]?.id]);
  });
});

describe('runtime: blobs', () => {
  it('hands a stored file to the next app as one Blob and stores what comes back', async () => {
    const { kernel, vault } = await testKernel();
    const seen: string[] = [];
    kernel.registry.register(textApp('copy-video', { input: 'Video', output: 'Video' }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<Blob | Uint8Array, Blob | Uint8Array>(port);
        app.onInput((c) => {
          seen.push(c instanceof Blob ? `Blob(${c.size})` : `bytes(${c.byteLength})`);
          app.emit(c);
        });
        app.onEnd(() => app.end());
      },
    });
    const bytes = new Uint8Array(Array.from({ length: 10 }, (_, i) => i));
    await vault.putBlob({ type: 'Video', name: 'v.mp4' }, new Blob([bytes]));
    const r = await kernel.run('vault:v.mp4 | copy-video');
    if (!r.ok || !('output' in r)) throw new Error(JSON.stringify(r));
    expect(seen).toEqual(['Blob(10)']);
    expect(r.output.blobRef).toBeDefined();
    const out = new Uint8Array(await (await vault.readBlob(r.output)).arrayBuffer());
    expect([...out]).toEqual([...bytes]);
  });

  it('lets an app read just part of a file, and still stores byte-chunk output', async () => {
    const { kernel, vault } = await testKernel();
    kernel.registry.register(textApp('tail', { input: 'Video', output: 'Video' }), {
      kind: 'inline',
      start: (port) => {
        const app = connect<Blob, Uint8Array>(port);
        // Random access: only the last 3 bytes are read, then re-emitted as two byte chunks.
        app.onInput(async (blob) => {
          const end = new Uint8Array(await blob.slice(blob.size - 3).arrayBuffer());
          app.emit(end.slice(0, 1));
          app.emit(end.slice(1));
        });
        app.onEnd(() => app.end());
      },
    });
    await vault.putBlob({ type: 'Video', name: 'big.mp4' }, new Blob([new Uint8Array(1000).map((_, i) => i % 256)]));
    const r = await kernel.run('vault:big.mp4 | tail');
    if (!r.ok || !('output' in r)) throw new Error(JSON.stringify(r));
    expect([...new Uint8Array(await (await vault.readBlob(r.output)).arrayBuffer())]).toEqual([229, 230, 231]);
  });
});
