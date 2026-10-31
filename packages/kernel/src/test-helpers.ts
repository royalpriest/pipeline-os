import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { MemoryBlobStore, Vault } from '@pipeline-os/vault';
import { upper } from '@pipeline-os/app-upper';
import { wordcount } from '@pipeline-os/app-wordcount';
import { sleep } from '@pipeline-os/app-sleep';
import upperManifest from '@pipeline-os/app-upper/pipe.json' with { type: 'json' };
import wordcountManifest from '@pipeline-os/app-wordcount/pipe.json' with { type: 'json' };
import sleepManifest from '@pipeline-os/app-sleep/pipe.json' with { type: 'json' };
import { AssetStore } from './assets.ts';
import { Kernel, type KernelOptions } from './kernel.ts';
import { inProcessLauncher } from './sandbox/host.ts';

export const manifests = { upper: upperManifest, wordcount: wordcountManifest, sleep: sleepManifest };

/**
 * A kernel with an in-memory vault and the first-party apps running
 * in-process. Pass `fetch` to serve asset downloads.
 */
export async function testKernel(opts: Partial<KernelOptions> & { fetch?: typeof fetch } = {}) {
  const { fetch, ...rest } = opts;
  const vault = new Vault({ indexedDB: new IDBFactory(), IDBKeyRange, blobs: new MemoryBlobStore() });
  const kernel = new Kernel({
    vault,
    launcher: inProcessLauncher(),
    ...(fetch && { assets: new AssetStore(vault.blobs, { fetch }) }),
    ...rest,
  });
  kernel.registry.register(upperManifest, { kind: 'inline', start: upper });
  kernel.registry.register(wordcountManifest, { kind: 'inline', start: wordcount });
  kernel.registry.register(sleepManifest, { kind: 'inline', start: sleep });
  const hello = await vault.put({ type: 'Text', name: 'hello.txt', data: 'hello world, this is Pipeline OS\n' });
  return { kernel, vault, hello };
}

export function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, 5);
    };
    tick();
  });
}
