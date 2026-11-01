import { formatIssues, parseAppMessage, type TypeCatalogue, type VaultItem } from '@pipeline-os/types';
import type { Vault } from '@pipeline-os/vault';
import type { PermissionManager } from './permissions.ts';
import { isTerminal, type ProcessStatus, type ProcessTable } from './process.ts';
import type { AssetProgress, AssetStore } from './assets.ts';
import { externalizeBlobs, internalizeBlobs } from './blob-fields.ts';
import type { Plan, PlannedApp } from './registry.ts';
import type { AppHandle, Launcher } from './sandbox/host.ts';

export interface RuntimeOptions {
  /**
   * A step fails if it goes this long without sending anything (output,
   * progress) and without its assets making download progress. Time spent
   * waiting on upstream input doesn't count. Long jobs are fine as long as
   * they report progress. Default 2 minutes.
   */
  idleTimeoutMs?: number;
  /** How long an app has to answer `init` with `ready`, counted from launch (after assets). Default 10 s. */
  readyTimeoutMs?: number;
  /** After `kill`, how long the app gets to clean up before it is terminated. Default 100 ms. */
  killGraceMs?: number;
  /**
   * Flow control, for apps that opt in (the SDK does). At most this many
   * input chunks are in flight to an app before it acknowledges them.
   * Default 8.
   */
  inputWindow?: number;
  /**
   * At most this many output chunks wait between two steps; a producer
   * that gets ahead is paused (it runs out of credit) until the next step
   * catches up. Default 16.
   */
  queueLimit?: number;
  /** Text source items are streamed in pieces this many characters long. Default 64 KiB. (Files go as one Blob.) */
  sourceChunkSize?: number;
}

export type RunResult =
  | { ok: true; pipelineRunId: string; output: VaultItem; items: VaultItem[] }
  | {
      ok: false;
      pipelineRunId: string;
      status: 'failed' | 'killed';
      error: string;
      /** Step number that caused it, counted from 1 as in error messages (the source is step 1). */
      step: number;
      /** Outputs of steps that finished before the failure. */
      items: VaultItem[];
    };

interface Deps {
  vault: Vault;
  processes: ProcessTable;
  launcher: Launcher;
  catalogue: TypeCatalogue;
  permissions: PermissionManager;
  assets: AssetStore;
  options?: RuntimeOptions;
}

class StepFailure extends Error {
  constructor(
    message: string,
    readonly status: 'failed' | 'killed' | 'cancelled',
  ) {
    super(message);
  }
}

/**
 * An async queue between two steps. Unix pipes without backpressure, for
 * now: the producer never blocks. (Phase 1 will add a high-water mark for
 * video so a fast decoder can't fill memory.)
 */
class Channel<T> implements AsyncIterable<T> {
  #items: T[] = [];
  #closed = false;
  #error: unknown;
  #wake: (() => void) | undefined;
  #spaceWaiters: (() => void)[] = [];
  /** Called each time the consumer takes an item (the producer may send another). */
  onTake: (() => void) | undefined;
  /** Largest number of items that have waited at once, for tests and ps. */
  peak = 0;

  get length(): number {
    return this.#items.length;
  }

  /** Resolves once fewer than `limit` items are waiting (or the channel closes). */
  space(limit: number): Promise<void> {
    if (this.#items.length < limit || this.#closed) return Promise.resolve();
    return new Promise((r) => this.#spaceWaiters.push(r));
  }

  push(item: T): void {
    if (this.#closed) return;
    this.#items.push(item);
    this.peak = Math.max(this.peak, this.#items.length);
    this.#wake?.();
  }
  close(error?: unknown): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#error = error;
    this.#wake?.();
    for (const w of this.#spaceWaiters.splice(0)) w();
  }
  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      if (this.#items.length) {
        const item = this.#items.shift() as T;
        for (const w of this.#spaceWaiters.splice(0)) w();
        this.onTake?.();
        yield item;
        continue;
      }
      if (this.#closed) {
        if (this.#error !== undefined) throw this.#error;
        return;
      }
      await new Promise<void>((r) => (this.#wake = r));
      this.#wake = undefined;
    }
  }
}

interface Stage {
  out: Channel<unknown>;
  /** Resolves with the step's stored output item. */
  stored: Promise<VaultItem>;
}

export class Runtime {
  readonly #d: Deps;
  readonly #opts: Required<RuntimeOptions>;

  constructor(deps: Deps) {
    this.#d = deps;
    this.#opts = {
      idleTimeoutMs: 2 * 60_000,
      readyTimeoutMs: 10_000,
      sourceChunkSize: 64 * 1024,
      killGraceMs: 100,
      inputWindow: 8,
      queueLimit: 16,
      ...deps.options,
    };
  }

  /**
   * Run a checked plan. Every app step starts at once and chunks flow
   * through as they are produced. Each step's output is stored with its
   * input as parent. The first failure or kill stops the rest.
   */
  run(plan: Plan, pipelineRunId: string = crypto.randomUUID()): { pipelineRunId: string; runIds: string[]; done: Promise<RunResult> } {
    const { processes } = this.#d;
    const runIds = plan.apps.map(() => crypto.randomUUID());
    const stops: ((f: StepFailure) => void)[] = [];
    let first: { step: number; failure: StepFailure } | undefined;

    const stopAll = (step: number, failure: StepFailure) => {
      if (first) return;
      first = { step, failure };
      stops.forEach((stop, i) => stepNo(plan.apps[i] as PlannedApp) !== step && stop(new StepFailure(`cancelled: step ${step} ${failure.status}`, 'cancelled')));
    };

    for (const [i, app] of plan.apps.entries()) {
      processes.create({
        runId: runIds[i] as string,
        pipelineRunId,
        step: stepNo(app),
        app: app.entry.manifest.id,
        version: app.entry.manifest.version,
      });
    }

    const source: Stage = { out: this.#sourceChannel(plan.source.item), stored: Promise.resolve(plan.source.item) };
    const stages: Stage[] = [source];
    const settled: Promise<VaultItem>[] = [];
    for (const [i, app] of plan.apps.entries()) {
      const upstream = stages[i] as Stage;
      const last = i === plan.apps.length - 1;
      const { stage, stop } = this.#startStep(app, runIds[i] as string, upstream, (f) => stopAll(stepNo(app), f), !last);
      stages.push(stage);
      stops.push(stop);
      settled.push(stage.stored);
    }

    const done = Promise.allSettled(settled).then(async (results): Promise<RunResult> => {
      const items = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      if (first) {
        const status = first.failure.status === 'killed' ? 'killed' : 'failed';
        return { ok: false, pipelineRunId, status, error: first.failure.message, step: first.step, items };
      }
      return { ok: true, pipelineRunId, output: items.at(-1) as VaultItem, items };
    });
    return { pipelineRunId, runIds, done };
  }

  #sourceChannel(item: VaultItem): Channel<unknown> {
    const ch = new Channel<unknown>();
    const size = this.#opts.sourceChunkSize;
    void (async () => {
      const def = this.#d.catalogue.resolve(item.type);
      if (!def.ok) throw new Error(def.message);
      const data = await internalizeBlobs(item.data, (path) => this.#d.vault.blobs.read(path));
      if (item.blobRef) {
        // The whole file as one Blob: a cheap handle to OPFS, so the app can
        // read just the parts it needs (a video's index, its audio track)
        // instead of the kernel pushing every byte through postMessage.
        ch.push(await this.#d.vault.readBlob(item));
      } else if (def.type.array) {
        const arr = Array.isArray(data) ? data : [];
        for (let at = 0; at < arr.length; at += 100) {
          await ch.space(this.#opts.queueLimit);
          ch.push(arr.slice(at, at + 100));
        }
      } else if (def.def.combine === 'concat' && typeof data === 'string') {
        // Paced: only as fast as the first app takes it.
        for (let at = 0; at < data.length; at += size) {
          await ch.space(this.#opts.queueLimit);
          ch.push(data.slice(at, at + size));
        }
      } else if (data !== undefined) {
        ch.push(data);
      }
      ch.close();
    })().catch((err: unknown) => ch.close(err instanceof Error ? err : new Error(String(err))));
    return ch;
  }

  #startStep(
    app: PlannedApp,
    runId: string,
    upstream: Stage,
    onFailure: (f: StepFailure) => void,
    /** Whether another step reads this one's output (the last step's output is only stored). */
    hasConsumer: boolean,
  ): { stage: Stage; stop: (f: StepFailure) => void } {
    const { processes, catalogue, permissions, launcher } = this.#d;
    const m = app.entry.manifest;
    const out = new Channel<unknown>();

    // Flow control (only once the app opts in with ready { flow: true }).
    let flow = false;
    let inFlight = 0;
    let ackWaiter: (() => void) | undefined;
    const wakeAck = () => {
      const w = ackWaiter;
      ackWaiter = undefined;
      w?.();
    };
    // Each chunk the next step takes frees a place in the queue: grant one more.
    out.onTake = () => {
      if (flow && state !== 'over') handle?.post({ type: 'credit', n: 1 });
    };
    const chunks: unknown[] = [];
    let state: 'starting' | 'running' | 'finishing' | 'over' = 'starting';
    let handle: AppHandle | undefined;
    let chunksIn = 0;
    let chunksOut = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let idle: ReturnType<typeof setTimeout> | undefined;
    // Cancels asset downloads when the step ends early.
    const abort = new AbortController();

    let resolveStored!: (item: VaultItem) => void;
    let rejectStored!: (err: unknown) => void;
    const stored = new Promise<VaultItem>((res, rej) => ((resolveStored = res), (rejectStored = rej)));
    stored.catch(() => undefined);

    const finish = (status: ProcessStatus, failure?: StepFailure) => {
      if (state === 'over') return;
      state = 'over';
      timers.forEach(clearTimeout);
      clearTimeout(idle);
      abort.abort();
      wakeAck();
      if (handle && failure && failure.status !== 'failed') {
        // Tell the app, give it a moment, then cut it off regardless. The
        // kernel already ignores anything it sends from here on.
        handle.post({ type: 'kill' });
        const h = handle;
        setTimeout(() => h.terminate(), this.#opts.killGraceMs);
      } else {
        handle?.terminate();
      }
      processes.update(runId, { status, chunksIn, chunksOut, ...(failure && { error: failure.message }) });
      if (failure) {
        processes.log(runId, { kind: 'error', message: failure.message });
        out.close(failure);
        rejectStored(failure);
        if (failure.status !== 'cancelled') onFailure(failure);
      }
    };
    const fail = (message: string, status: 'failed' | 'killed' | 'cancelled' = 'failed') =>
      finish(status, new StepFailure(message, status));

    processes.onKill(runId, () => fail('killed by user', 'killed'));
    // While input is still streaming in, a quiet step is just waiting on its
    // upstream, which has its own idle timer; the clock runs only before
    // input starts and after it ends.
    let feeding = false;
    const touch = () => {
      if (state === 'over') return;
      clearTimeout(idle);
      if (feeding) return;
      idle = setTimeout(() => fail(`no progress for ${fmtMs(this.#opts.idleTimeoutMs)}`), this.#opts.idleTimeoutMs);
    };
    touch();

    const effective = permissions.effective(m);

    const store = async () => {
      // A step can finish before its upstream does (think `head`); its
      // parent must be in the vault first, and must have succeeded.
      const parent = await upstream.stored;
      const item = await this.#store(app, runId, [parent.id, ...[...extraParents].filter((id) => id !== parent.id)], chunks);
      processes.update(runId, { writes: [item.id] });
      processes.log(runId, { kind: 'write', message: `wrote ${item.type}`, itemId: item.id });
      return item;
    };

    const onMessage = (data: unknown) => {
      if (state === 'over') return;
      const parsed = parseAppMessage(data);
      if (!parsed.ok) {
        processes.log(runId, { kind: 'dropped', message: `malformed message: ${formatIssues(parsed.issues)}` });
        return;
      }
      touch();
      const msg = parsed.value;
      switch (msg.type) {
        case 'ready':
          if (state !== 'starting') return processes.log(runId, { kind: 'dropped', message: 'duplicate ready' });
          state = 'running';
          flow = msg.flow === true;
          // A queue's worth of credit to start; the last step's output is only stored, so it needn't wait.
          if (flow) handle?.post({ type: 'credit', n: hasConsumer ? this.#opts.queueLimit : 2 ** 30 });
          processes.update(runId, { status: 'running' });
          void pump();
          return;
        case 'ack':
          inFlight = Math.max(0, inFlight - msg.n);
          wakeAck();
          return;
        case 'progress':
          processes.update(runId, { progress: { pct: msg.pct, ...(msg.note !== undefined && { note: msg.note }) } });
          return;
        case 'error':
          return fail(msg.message);
        case 'request-asset':
          return void serveAsset(msg.name);
        case 'request-item':
          return void serveItem(msg.itemType);
        case 'output': {
          if (state !== 'running')
            return processes.log(runId, { kind: 'dropped', message: `output before ready` });
          if (msg.chunk !== undefined) {
            const check = catalogue.checkChunk(app.outputType, msg.chunk);
            if (!check.ok) return fail(`emitted bad output: ${check.message}`);
            chunks.push(msg.chunk);
            out.push(msg.chunk);
            chunksOut++;
          }
          if (msg.done) {
            state = 'finishing';
            out.close();
            processes.update(runId, { chunksOut });
            store().then(
              (item) => {
                resolveStored(item);
                finish('done');
              },
              (err: unknown) => {
                if (err instanceof StepFailure) fail(err.message, 'cancelled');
                else fail(`could not store output: ${err instanceof Error ? err.message : String(err)}`);
              },
            );
            handle?.terminate();
          } else if (chunksOut % 16 === 0) {
            processes.update(runId, { chunksOut });
          }
          return;
        }
      }
    };

    const pump = async () => {
      upstream.stored.then(
        (parent) => {
          addRead(parent.id);
          processes.log(runId, { kind: 'read', message: `reading ${parent.type}`, itemId: parent.id });
        },
        () => undefined,
      );
      feeding = true;
      clearTimeout(idle);
      try {
        for await (const chunk of upstream.out) {
          if (state !== 'running') return;
          // Wait while the app has a full window of unhandled chunks.
          while (flow && inFlight >= this.#opts.inputWindow && state === 'running') {
            await new Promise<void>((r) => (ackWaiter = r));
          }
          if (state !== 'running') return;
          if (flow) inFlight++;
          chunksIn++;
          // Cloned, not transferred: the upstream step still needs its copy to store.
          handle?.post({ type: 'input', chunk, done: false });
          if (chunksIn % 16 === 0) processes.update(runId, { chunksIn });
        }
        if (state === 'running') {
          handle?.post({ type: 'input', done: true });
          processes.update(runId, { chunksIn, queuePeak: upstream.out.peak });
          feeding = false;
          touch();
        }
      } catch (err) {
        // Upstream failed; its failure has already stopped the pipeline.
        if (!(err instanceof StepFailure)) fail(`could not read input: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    // Reports download progress in ps and keeps the idle timer quiet.
    const downloadProgress = () => {
      let lastPct = -1;
      return ({ loaded, total, current }: AssetProgress) => {
        touch();
        const pct = total ? Math.floor((loaded / total) * 100) : 100;
        if (pct === lastPct) return;
        lastPct = pct;
        processes.update(runId, { progress: { pct, note: `loading ${current ?? 'assets'} (${mb(loaded)} / ${mb(total)} MB)` } });
      };
    };

    // Items read beyond the piped input; they become parents of the output.
    const extraParents = new Set<string>();
    const addRead = (id: string) => {
      const reads = processes.get(runId)?.reads ?? [];
      if (!reads.includes(id)) processes.update(runId, { reads: [...reads, id] });
    };

    // An app may read the nearest item of a permitted type in its input's
    // lineage (e.g. the Video its Highlights came from), and nothing else.
    const serveItem = async (itemType: string) => {
      const reply = (p: { item?: VaultItem; blob?: Blob; error?: string }) => {
        if (state === 'over') return;
        const item = p.item && {
          id: p.item.id,
          type: p.item.type,
          createdAt: p.item.createdAt,
          ...(p.item.name !== undefined && { name: p.item.name }),
          ...(p.item.data !== undefined && { data: p.item.data }),
        };
        handle?.post({ type: 'item', itemType, ...(item && { item }), ...(p.blob && { blob: p.blob }), ...(p.error && { error: p.error }) });
      };
      if (!m.permissions.read.some((t) => catalogue.compatible(itemType, t))) {
        processes.log(runId, { kind: 'dropped', message: `refused read of ${itemType}: not in permissions.read` });
        return reply({ error: `${m.id} may not read ${itemType}: it is not in the manifest's permissions.read` });
      }
      try {
        const input = await upstream.stored;
        const { ancestors } = await this.#d.vault.lineage(input.id);
        const found = [input, ...ancestors].find((i) => catalogue.compatible(i.type, itemType));
        if (!found) return reply({ error: `there is no ${itemType} in the lineage of this step's input` });
        const blob = found.blobRef ? await this.#d.vault.readBlob(found) : undefined;
        const data = await internalizeBlobs(found.data, (path) => this.#d.vault.blobs.read(path));
        extraParents.add(found.id);
        addRead(found.id);
        processes.log(runId, { kind: 'read', message: `read ${found.type}${found.name ? ` ${found.name}` : ''}`, itemId: found.id });
        reply({ item: { ...found, ...(data !== undefined && { data }) }, ...(blob && { blob }) });
      } catch (err) {
        reply({ error: `could not read ${itemType}: ${err instanceof Error ? err.message : String(err)}` });
      }
    };

    // An app may ask for any asset its manifest lists, and nothing else.
    const serveAsset = async (name: string) => {
      const asset = Object.hasOwn(m.assets ?? {}, name) ? m.assets?.[name] : undefined;
      if (!asset) {
        processes.log(runId, { kind: 'dropped', message: `request for unknown asset "${name}"` });
        handle?.post({ type: 'asset', name, error: `${m.id} has no asset named "${name}"` });
        return;
      }
      try {
        const blob = await this.#d.assets.getAll({ [name]: asset }, { signal: abort.signal, onProgress: downloadProgress() });
        if (state === 'over') return;
        processes.log(runId, { kind: 'read', message: `asset ready: ${name}` });
        handle?.post({ type: 'asset', name, blob: blob[name] as Blob });
      } catch (err) {
        if (state === 'over') return;
        handle?.post({ type: 'asset', name, error: err instanceof Error ? err.message : String(err) });
      }
    };

    const launch = (assets: Record<string, Blob> | undefined) => {
      if (state === 'over') return;
      try {
        handle = launcher(app.entry, { runId, network: effective.network });
      } catch (err) {
        return fail(`could not start: ${err instanceof Error ? err.message : String(err)}`);
      }
      const ready = this.#opts.readyTimeoutMs;
      timers.push(setTimeout(() => state === 'starting' && fail(`did not answer init within ${fmtMs(ready)}`), ready));
      handle.onCrash((message) => fail(`crashed: ${message}`));
      handle.onMessage(onMessage);
      handle.post({ type: 'init', runId, options: app.options, permissions: effective, ...(assets && { assets }) });
    };

    // Assets are fetched and verified on this side of the sandbox, then
    // handed over as Blobs: the app never needs the network.
    const wanted = Object.fromEntries(Object.entries(m.assets ?? {}).filter(([, a]) => a.load !== 'request'));
    if (!Object.keys(wanted).length) {
      launch(undefined);
    } else {
      this.#d.assets
        .getAll(wanted, { signal: abort.signal, onProgress: downloadProgress() })
        .then(
          (assets) => {
            processes.log(runId, { kind: 'read', message: `assets ready: ${Object.keys(assets).join(', ')}` });
            launch(assets);
          },
          (err: unknown) => {
            if (!abort.signal.aborted) fail(`could not load assets: ${err instanceof Error ? err.message : String(err)}`);
          },
        );
    }

    return {
      stage: { out, stored },
      stop: (f) => {
        // A step that has sent all its output is left to finish storing it.
        if (state !== 'finishing' && !isTerminal(processes.get(runId)?.status ?? 'done')) finish(f.status, f);
      },
    };
  }

  async #store(app: PlannedApp, runId: string, parents: string[], chunks: unknown[]): Promise<VaultItem> {
    const { catalogue, vault } = this.#d;
    const m = app.entry.manifest;
    const r = catalogue.resolve(app.outputType);
    if (!r.ok) throw new Error(r.message);
    const base = {
      id: crypto.randomUUID(),
      type: app.outputType,
      parents,
      producedBy: { app: m.id, version: m.version, runId },
    };
    if (r.def.storage === 'blob') return vault.putBlob(base, new Blob(chunks as BlobPart[]));
    let data: unknown;
    if (r.type.array) data = chunks.flatMap((c) => (Array.isArray(c) ? c : [c]));
    else if (r.def.combine === 'concat') data = (chunks as string[]).join('');
    else if (chunks.length === 1) data = chunks[0];
    else throw new Error(`${app.outputType} output must be exactly one chunk, got ${chunks.length}`);
    // Files inside the output (e.g. each Clip's video) go to blob storage.
    const ext = await externalizeBlobs(data, `blobs/${base.id}`, (path, blob) => vault.blobs.write(path, blob));
    try {
      return await vault.put({ ...base, data: ext.data });
    } catch (err) {
      await Promise.all(ext.written.map((path) => vault.blobs.delete(path).catch(() => undefined)));
      throw err;
    }
  }
}

const stepNo = (app: PlannedApp) => app.index + 1;

const mb = (bytes: number) => (bytes / 1e6).toFixed(1);

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${ms / 1000}s` : `${ms}ms`;
}
