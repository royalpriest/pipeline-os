import { describe, expect, it, vi } from 'vitest';
import type { AppToKernel } from '@pipeline-os/types';
import { connect } from './index.ts';

/** Drive an app from the kernel side of a MessageChannel. */
function harness() {
  const { port1, port2 } = new MessageChannel();
  const received: AppToKernel[] = [];
  port1.addEventListener('message', (e) => received.push(e.data as AppToKernel));
  port1.start();
  const next = (n: number) =>
    vi.waitFor(() => {
      if (received.length < n) throw new Error(`have ${received.length} messages`);
    });
  return { port: port2, send: (m: unknown) => port1.postMessage(m), received, next };
}

const init = { type: 'init', runId: 'r1', options: { n: 2 }, permissions: { read: [], network: false } };

describe('app-sdk', () => {
  it('does the handshake, then streams in order through async handlers', async () => {
    const h = harness();
    const app = connect<string, string>(h.port);
    const seen: string[] = [];
    app.onInit(async () => {
      await new Promise((r) => setTimeout(r, 5));
      seen.push(`init n=${String(app.options.n)}`);
    });
    app.onInput(async (c) => {
      await new Promise((r) => setTimeout(r, c === 'a' ? 10 : 0));
      seen.push(c);
      app.emit(c.toUpperCase());
    });
    app.onEnd(() => app.end());

    h.send(init);
    h.send({ type: 'input', chunk: 'a', done: false });
    h.send({ type: 'input', chunk: 'b', done: true });
    await h.next(4);
    expect(seen).toEqual(['init n=2', 'a', 'b']);
    expect(h.received).toEqual([
      { type: 'ready' },
      { type: 'output', chunk: 'A', done: false },
      { type: 'output', chunk: 'B', done: false },
      { type: 'output', done: true },
    ]);
  });

  it('turns a thrown error into an error message and goes quiet', async () => {
    const h = harness();
    const app = connect<string, string>(h.port);
    app.onInput(() => {
      throw new Error('bad input');
    });
    h.send(init);
    h.send({ type: 'input', chunk: 'x', done: false });
    h.send({ type: 'input', chunk: 'y', done: true });
    await h.next(2);
    await new Promise((r) => setTimeout(r, 10));
    expect(h.received).toEqual([{ type: 'ready' }, { type: 'error', message: 'bad input' }]);
  });

  it('drops malformed messages and input before init', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness();
    const onInput = vi.fn();
    connect(h.port).onInput(onInput);
    h.send({ type: 'input', chunk: 'early', done: false });
    h.send({ type: 'evil' });
    h.send(init);
    await h.next(1);
    expect(onInput).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => c.join(' '))).toEqual([
      '[app-sdk] dropped input before init',
      '[app-sdk] dropped malformed message: type: unknown type "evil"',
    ]);
    warn.mockRestore();
  });

  it('aborts its signal on kill', async () => {
    const h = harness();
    const app = connect(h.port);
    h.send(init);
    h.send({ type: 'kill' });
    await vi.waitFor(() => expect(app.signal.aborted).toBe(true));
  });
});
