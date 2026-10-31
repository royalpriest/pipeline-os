import type { KernelToApp } from '@pipeline-os/types';
import type { AppEntry } from '../registry.ts';

/** The kernel's side of one running app. */
export interface AppHandle {
  post(msg: KernelToApp, transfer?: Transferable[]): void;
  onMessage(fn: (data: unknown) => void): void;
  /** The app crashed or failed to load (e.g. a worker `error` event). */
  onCrash(fn: (message: string) => void): void;
  /** Hard stop. Idempotent. */
  terminate(): void;
}

export interface LaunchContext {
  runId: string;
  network: boolean;
}

export type Launcher = (entry: AppEntry, ctx: LaunchContext) => AppHandle;

/** Config the bootstrap reads from the worker's `name`. */
export interface BootConfig {
  entry: string;
  network: boolean;
  runId: string;
}

/**
 * Starts worker apps in the browser. `createWorker` comes from the shell so
 * the bundler can see the bootstrap file, e.g.
 *
 *   workerLauncher((name) => new Worker(new URL('./sandbox.worker.ts', import.meta.url), { type: 'module', name }))
 *
 * where `sandbox.worker.ts` imports `@pipeline-os/kernel/sandbox/worker-bootstrap`.
 */
export function workerLauncher(createWorker: (name: string) => Worker): Launcher {
  return (entry, ctx) => {
    if (entry.source.kind !== 'url') throw new Error(`${entry.manifest.id}: workerLauncher needs a url source`);
    const config: BootConfig = { entry: entry.source.url, network: ctx.network, runId: ctx.runId };
    const worker = createWorker(JSON.stringify(config));
    let crash: ((m: string) => void) | undefined;
    let terminated = false;
    worker.addEventListener('error', (e) => {
      e.preventDefault();
      crash?.(e.message || 'the app crashed or failed to load');
    });
    worker.addEventListener('messageerror', () => crash?.('the app sent a message that could not be deserialised'));
    return {
      post: (msg, transfer = []) => !terminated && worker.postMessage(msg, transfer),
      onMessage: (fn) => worker.addEventListener('message', (e) => fn(e.data)),
      onCrash: (fn) => void (crash = fn),
      terminate: () => {
        terminated = true;
        worker.terminate();
      },
    };
  };
}

/**
 * Runs `inline` apps in this realm over a MessageChannel. Messages are still
 * structured-cloned and validated, so the kernel behaves exactly as with
 * workers; there is just no isolation. For tests and trusted built-ins only.
 */
export function inProcessLauncher(): Launcher {
  return (entry) => {
    if (entry.source.kind !== 'inline') throw new Error(`${entry.manifest.id}: inProcessLauncher needs an inline source`);
    const { port1, port2 } = new MessageChannel();
    let terminated = false;
    let crash: ((m: string) => void) | undefined;
    const start = entry.source.start;
    queueMicrotask(() => {
      try {
        start(port2);
      } catch (err) {
        crash?.(err instanceof Error ? err.message : String(err));
      }
    });
    return {
      post: (msg, transfer = []) => !terminated && port1.postMessage(msg, transfer),
      onMessage: (fn) => {
        port1.addEventListener('message', (e) => !terminated && fn(e.data));
        port1.start();
      },
      onCrash: (fn) => void (crash = fn),
      terminate: () => {
        if (terminated) return;
        terminated = true;
        port1.close();
        port2.close();
      },
    };
  };
}

/** Use workers for url apps and in-process for inline ones. */
export function mixedLauncher(worker: Launcher, inline: Launcher = inProcessLauncher()): Launcher {
  return (entry, ctx) => (entry.source.kind === 'url' ? worker : inline)(entry, ctx);
}
