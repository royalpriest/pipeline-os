import { connect } from '@pipeline-os/app-sdk';
import { describe, expect, it } from 'vitest';
import type { Manifest } from '@pipeline-os/types';
import { testKernel, waitFor } from './test-helpers.ts';

const app = (id: string): Manifest => ({
  id,
  version: '1.0.0',
  entry: './x.js',
  kind: 'worker',
  input: 'Text',
  output: 'Text',
  permissions: { read: [], network: false },
  runs: 'local',
});
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A producer that turns its input into `n` chunks as fast as it is allowed, and a slow consumer. */
async function setup(n: number, opts: { queueLimit?: number; inputWindow?: number; sourceChunkSize?: number } = {}) {
  const t = await testKernel(opts);
  const counts = { produced: 0, consumed: 0, maxAhead: 0 };
  t.kernel.registry.register(app('flood'), {
    kind: 'inline',
    start: (port) => {
      const a = connect<string, string>(port);
      a.onEnd(async () => {
        for (let i = 0; i < n; i++) {
          await a.emit(`chunk ${i} `);
          counts.produced++;
          counts.maxAhead = Math.max(counts.maxAhead, counts.produced - counts.consumed);
        }
        await a.end();
      });
    },
  });
  t.kernel.registry.register(app('slow'), {
    kind: 'inline',
    start: (port) => {
      const a = connect<string, string>(port);
      let words = 0;
      a.onInput(async (c) => {
        await tick(1);
        words += c.trim().split(/\s+/).length;
        counts.consumed++;
      });
      a.onEnd(() => a.end(String(words)));
    },
  });
  return { ...t, counts };
}

describe('flow control between steps', () => {
  it('pauses a fast producer so at most a queue of chunks waits for a slow consumer', async () => {
    const { kernel, counts } = await setup(300, { queueLimit: 16, inputWindow: 8 });
    const r = await kernel.run('vault:hello.txt | flood | slow');
    expect(r.ok && 'output' in r && r.output.data).toBe('600');
    const slow = kernel.ps().find((p) => p.app === 'slow');
    expect(slow?.queuePeak).toBeLessThanOrEqual(16);
    // The producer never gets more than the queue plus the consumer's window ahead.
    expect(counts.maxAhead).toBeLessThanOrEqual(16 + 8 + 2);
    expect(counts.produced).toBe(300);
  });

  it('paces the source too: a big text is read only as fast as the first app takes it', async () => {
    // 10,000 characters in 10-character pieces: 1,000 chunks for a consumer taking ~1 ms each.
    const { kernel, vault } = await setup(0, { queueLimit: 4, sourceChunkSize: 10 });
    await vault.put({ type: 'Text', name: 'big.txt', data: 'word '.repeat(2000) });
    const r = await kernel.run('vault:big.txt | slow');
    expect(r.ok && 'output' in r && r.output.data).toBe('2000');
    expect(kernel.ps()[0]?.chunksIn).toBe(1000);
    expect(kernel.ps()[0]?.queuePeak).toBeLessThanOrEqual(4);
  });

  it("doesn't hold back the last step, whose output is only stored", async () => {
    const { kernel, counts } = await setup(200, { queueLimit: 2 });
    const r = await kernel.run('vault:hello.txt | flood');
    expect(r.ok).toBe(true);
    expect(counts.produced).toBe(200);
  });

  it('still feeds apps that never opt in (no ready.flow), without limits', async () => {
    const { kernel } = await testKernel({ queueLimit: 2, inputWindow: 1 });
    kernel.registry.register(app('raw'), {
      kind: 'inline',
      start: (port) => {
        let n = 0;
        port.addEventListener('message', (e: MessageEvent) => {
          const m = e.data as { type: string; chunk?: string; done?: boolean };
          if (m.type === 'init') port.postMessage({ type: 'ready' });
          if (m.type === 'input' && m.chunk) n++;
          if (m.type === 'input' && m.done) port.postMessage({ type: 'output', chunk: `${n} chunks`, done: true });
        });
        port.start();
      },
    });
    const r = await kernel.run('vault:hello.txt | upper | raw');
    expect(r.ok && 'output' in r && r.output.data).toBe('1 chunks');
  });

  it('kills a producer that is waiting for credit', async () => {
    const { kernel, counts } = await setup(1_000_000, { queueLimit: 4, inputWindow: 2 });
    const s = await kernel.start('vault:hello.txt | flood | slow');
    if (!s.ok) throw new Error(s.errors.join());
    await waitFor(() => counts.produced > 20);
    kernel.kill(s.runIds[0] as string);
    expect(await s.done).toMatchObject({ ok: false, status: 'killed' });
    const before = counts.produced;
    await tick(30);
    expect(counts.produced - before).toBeLessThanOrEqual(1);
  });
});
