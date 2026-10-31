import { Kernel, workerLauncher } from '@pipeline-os/kernel';
import { Vault } from '@pipeline-os/vault';
import { builtinApps } from './apps.ts';

export const vault = new Vault();

export const kernel = new Kernel({
  vault,
  launcher: workerLauncher(
    (name) => new Worker(new URL('./sandbox.worker.ts', import.meta.url), { type: 'module', name }),
  ),
});

for (const app of builtinApps) kernel.registry.register(app.manifest, app.source);

export const HELLO = 'hello world, this is Pipeline OS\n';

/** Put hello.txt in the vault on first visit. */
export async function seed(): Promise<void> {
  if (!(await vault.getByName('hello.txt'))) await vault.put({ type: 'Text', name: 'hello.txt', data: HELLO });
}

// Handy in devtools: `pipelineOS.kernel.ps()`.
Object.assign(globalThis, { pipelineOS: { kernel, vault } });
