/**
 * Runs first in every app worker: lock the scope down, then import the app.
 *
 * Messages that arrive while the app module is loading (the kernel sends
 * `init` straight away) are buffered and replayed once the app has added
 * its listeners, so nothing is lost and order is kept.
 */
import type { BootConfig } from './host.ts';
import { lockdown } from './lockdown.ts';

const scope = globalThis as unknown as Record<string, unknown> & {
  name: string;
  addEventListener: (t: 'message', fn: (e: MessageEvent) => void) => void;
  removeEventListener: (t: 'message', fn: (e: MessageEvent) => void) => void;
  dispatchEvent: (e: Event) => boolean;
  postMessage: (m: unknown) => void;
};

const config = JSON.parse(scope.name) as BootConfig;

const buffered: unknown[] = [];
const buffer = (e: MessageEvent) => {
  e.stopImmediatePropagation();
  buffered.push(e.data);
};
scope.addEventListener('message', buffer);

lockdown(scope, { network: config.network });

import(/* @vite-ignore */ config.entry).then(
  () => {
    scope.removeEventListener('message', buffer);
    for (const data of buffered.splice(0)) scope.dispatchEvent(new MessageEvent('message', { data }));
  },
  (err: unknown) => {
    scope.postMessage({ type: 'error', message: `failed to load app: ${err instanceof Error ? err.message : String(err)}` });
  },
);
