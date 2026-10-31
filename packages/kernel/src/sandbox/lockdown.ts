/**
 * Strips capabilities from a worker's global scope before app code runs.
 *
 * - Network (unless granted): fetch, XHR, WebSocket, EventSource,
 *   WebTransport, importScripts.
 * - Always: direct storage (IndexedDB, Cache Storage, OPFS) and channels to
 *   other contexts (BroadcastChannel, nested workers). Apps never talk to
 *   each other or to the vault; all data goes through the kernel.
 *
 * This is defence in depth, not a security boundary on its own: dynamic
 * `import()` cannot be removed from JS. The real fence for untrusted apps is
 * serving them with `Content-Security-Policy: default-src 'none';
 * script-src 'self'` (see the shell's Vite config) and, later, a separate
 * origin per app.
 */

export const NETWORK_APIS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts'] as const;
export const ALWAYS_BLOCKED = ['indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker'] as const;

export function lockdown(scope: object, opts: { network: boolean }): string[] {
  const names: string[] = [...ALWAYS_BLOCKED, ...(opts.network ? [] : NETWORK_APIS)];
  const removed: string[] = [];
  for (const name of names) if (block(scope, name)) removed.push(name);
  const nav = (scope as { navigator?: object }).navigator;
  if (nav && block(nav, 'storage')) removed.push('navigator.storage');
  return removed;
}

/**
 * Replace `name` on the object and on every prototype that defines it, so
 * `Object.getPrototypeOf(self).fetch` is gone too.
 */
function block(target: object, name: string): boolean {
  if (!(name in target)) return false;
  const blocked = blocker(name);
  const desc = { get: () => blocked, set: () => undefined, configurable: false, enumerable: false };
  for (let o: object | null = Object.getPrototypeOf(target) as object | null; o; o = Object.getPrototypeOf(o) as object | null) {
    if (Object.hasOwn(o, name) && Object.getOwnPropertyDescriptor(o, name)?.configurable)
      Object.defineProperty(o, name, desc);
  }
  if (!Object.hasOwn(target, name) || Object.getOwnPropertyDescriptor(target, name)?.configurable)
    Object.defineProperty(target, name, desc);
  return true;
}

function blocker(name: string): unknown {
  const fail = (): never => {
    throw new Error(`${name} is not available to Pipeline OS apps`);
  };
  // Throws when called, constructed or touched. (A `function` target, so
  // `new` reaches the construct trap.)
  return new Proxy(function blocked() {}, {
    apply: fail,
    construct: fail,
    get: (_t, prop) => (prop === Symbol.toPrimitive || prop === 'toString' ? () => `[blocked ${name}]` : fail()),
  });
}
