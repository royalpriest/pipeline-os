/**
 * The app side of the kernel protocol. An app is a module that calls
 * `connect()` and registers handlers:
 *
 *   const app = connect<string, string>();
 *   app.onInput((chunk) => app.emit(chunk.toUpperCase()));
 *   app.onEnd(() => app.end());
 *
 * The SDK does the handshake (init → ready), validates every kernel message,
 * runs handlers one at a time in arrival order, turns thrown errors into an
 * `error` message so the kernel fails the step, and does flow control:
 * it acknowledges each input chunk once its handler has finished, and holds
 * output until the kernel grants credit. `await app.emit(...)` in a handler
 * to let a slow next step pause this one.
 */
import {
  formatIssues,
  parseKernelMessage,
  type AppToKernel,
  type InitMsg,
  type Permissions,
} from '@pipeline-os/types';

/** Anything you can postMessage to and receive from: a worker's `self` or a MessagePort. */
export interface Endpoint {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  start?(): void;
}

export interface ReadItem {
  item: { id: string; type: string; name?: string; data?: unknown; createdAt: number };
  /** The item's file, for blob types such as Video. */
  blob?: Blob;
}

type Handler<A extends unknown[]> = (...args: A) => void | Promise<void>;

export interface App<In, Out> {
  /** Options from the pipeline step, after defaults. Available once init arrives. */
  readonly options: Readonly<Record<string, unknown>>;
  readonly runId: string;
  readonly permissions: Readonly<Permissions>;
  /** The manifest's `load: init` assets (model weights etc.), verified and cached by the kernel. */
  readonly assets: Readonly<Record<string, Blob>>;
  /**
   * Any asset the manifest lists, by name. `init` assets resolve at once;
   * `request` assets are downloaded (once per device) when first asked for.
   */
  asset(name: string): Promise<Blob>;
  /**
   * The nearest item of `type` in this step's input lineage, e.g. the Video
   * some Highlights were made from. The type must be in the manifest's
   * `permissions.read`; the item becomes a parent of this step's output.
   */
  readItem(type: string): Promise<ReadItem>;
  /** Aborted when the kernel sends `kill`. Pass it to long waits. */
  readonly signal: AbortSignal;

  onInit(fn: Handler<[InitMsg]>): void;
  onInput(fn: Handler<[In]>): void;
  /** Input is complete. Call `end()` here (or earlier) to finish. */
  onEnd(fn: Handler<[]>): void;
  onKill(fn: () => void): void;

  /**
   * Send a chunk downstream. Resolves once it has been sent: if the next
   * step is behind, that waits until it catches up (flow control). Await it
   * in onInput to pass that pressure back upstream.
   */
  emit(chunk: Out): Promise<void>;
  /** Send the final (optional) chunk and finish the step. */
  end(chunk?: Out): Promise<void>;
  /** 0–100, shown in the ps view. */
  progress(pct: number, note?: string): void;
  fail(message: string): void;
}

export function connect<In = unknown, Out = unknown>(
  endpoint: Endpoint = globalThis as unknown as Endpoint,
): App<In, Out> {
  const handlers = {
    init: [] as Handler<[InitMsg]>[],
    input: [] as Handler<[In]>[],
    end: [] as Handler<[]>[],
    kill: [] as (() => void)[],
  };
  const abort = new AbortController();
  const requested = new Map<string, { promise: Promise<Blob>; resolve: (b: Blob) => void; reject: (e: Error) => void }>();
  const reads = new Map<string, { promise: Promise<ReadItem>; resolve: (r: ReadItem) => void; reject: (e: Error) => void }>();
  let init: InitMsg | undefined;
  let finished = false;
  let queue: Promise<void> = Promise.resolve();

  // Flow control: output chunks wait in order until the kernel grants credit.
  let credit = 0;
  const outbox: { msg: AppToKernel & { type: 'output' }; resolve: () => void; reject: (e: Error) => void }[] = [];
  const flush = () => {
    for (;;) {
      const next = outbox[0];
      if (!next) return;
      const costs = next.msg.chunk !== undefined;
      if (costs && credit <= 0) return;
      if (costs) credit--;
      outbox.shift();
      post(next.msg);
      next.resolve();
    }
  };
  const send = (msg: AppToKernel & { type: 'output' }) =>
    new Promise<void>((resolve, reject) => {
      outbox.push({ msg, resolve, reject });
      flush();
    });

  const post = (msg: AppToKernel) => {
    if (finished) {
      console.warn('[app-sdk] ignoring message after the step finished:', msg.type);
      return;
    }
    if (msg.type === 'error' || (msg.type === 'output' && msg.done)) finished = true;
    endpoint.postMessage(msg);
  };

  const run = (fn: () => Promise<void>) => {
    queue = queue.then(async () => {
      if (finished || abort.signal.aborted) return;
      try {
        await fn();
      } catch (err) {
        if (!abort.signal.aborted) post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  };

  endpoint.addEventListener('message', (event: MessageEvent) => {
    const parsed = parseKernelMessage(event.data);
    if (!parsed.ok) {
      console.warn('[app-sdk] dropped malformed message:', formatIssues(parsed.issues));
      return;
    }
    const msg = parsed.value;
    switch (msg.type) {
      case 'init':
        if (init) return console.warn('[app-sdk] dropped duplicate init');
        init = msg;
        run(async () => {
          for (const h of handlers.init) await h(msg);
          endpoint.postMessage({ type: 'ready', flow: true } satisfies AppToKernel);
        });
        return;
      case 'input':
        if (!init) return console.warn('[app-sdk] dropped input before init');
        run(async () => {
          if (msg.chunk !== undefined) {
            for (const h of handlers.input) await h(msg.chunk as In);
            // Handled: the kernel may send the next chunk.
            if (!finished) endpoint.postMessage({ type: 'ack', n: 1 } satisfies AppToKernel);
          }
          if (msg.done) for (const h of handlers.end) await h();
        });
        return;
      case 'asset': {
        const waiting = requested.get(msg.name);
        if (!waiting) return console.warn(`[app-sdk] dropped unrequested asset "${msg.name}"`);
        if (msg.blob) waiting.resolve(msg.blob);
        else {
          requested.delete(msg.name); // let a later call retry
          waiting.reject(new Error(msg.error ?? `asset "${msg.name}" is not available`));
        }
        return;
      }
      case 'item': {
        const waiting = reads.get(msg.itemType);
        if (!waiting) return console.warn(`[app-sdk] dropped unrequested item "${msg.itemType}"`);
        if (msg.item) waiting.resolve({ item: msg.item, ...(msg.blob && { blob: msg.blob }) });
        else {
          reads.delete(msg.itemType);
          waiting.reject(new Error(msg.error ?? `could not read ${msg.itemType}`));
        }
        return;
      }
      case 'credit':
        credit += msg.n;
        flush();
        return;
      case 'kill':
        abort.abort();
        for (const o of outbox.splice(0)) o.reject(new Error('killed'));
        for (const r of requested.values()) r.reject(new Error('killed'));
        for (const r of reads.values()) r.reject(new Error('killed'));
        for (const h of handlers.kill) h();
        return;
    }
  });
  endpoint.start?.();

  const need = (): InitMsg => {
    if (!init) throw new Error('app is not initialised yet');
    return init;
  };

  return {
    get options() {
      return need().options;
    },
    get runId() {
      return need().runId;
    },
    get permissions() {
      return need().permissions;
    },
    get assets() {
      return need().assets ?? {};
    },
    asset(name) {
      const ready = need().assets?.[name];
      if (ready) return Promise.resolve(ready);
      let entry = requested.get(name);
      if (!entry) {
        let resolve!: (b: Blob) => void;
        let reject!: (e: Error) => void;
        const promise = new Promise<Blob>((res, rej) => ((resolve = res), (reject = rej)));
        entry = { promise, resolve, reject };
        requested.set(name, entry);
        endpoint.postMessage({ type: 'request-asset', name } satisfies AppToKernel);
      }
      return entry.promise;
    },
    readItem(type) {
      need();
      let entry = reads.get(type);
      if (!entry) {
        let resolve!: (r: ReadItem) => void;
        let reject!: (e: Error) => void;
        const promise = new Promise<ReadItem>((res, rej) => ((resolve = res), (reject = rej)));
        entry = { promise, resolve, reject };
        reads.set(type, entry);
        endpoint.postMessage({ type: 'request-item', itemType: type } satisfies AppToKernel);
      }
      return entry.promise;
    },
    signal: abort.signal,
    onInit: (fn) => void handlers.init.push(fn),
    onInput: (fn) => void handlers.input.push(fn),
    onEnd: (fn) => void handlers.end.push(fn),
    onKill: (fn) => void handlers.kill.push(fn),
    emit: (chunk) => send({ type: 'output', chunk, done: false }),
    end: (chunk) => send(chunk === undefined ? { type: 'output', done: true } : { type: 'output', chunk, done: true }),
    progress: (pct, note) =>
      post({ type: 'progress', pct: Math.max(0, Math.min(100, pct)), ...(note !== undefined && { note }) }),
    fail: (message) => post({ type: 'error', message }),
  };
}

/** Resolve after `ms`, or reject when `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true });
  });
}
