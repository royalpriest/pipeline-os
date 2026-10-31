import { describe, expect, it } from 'vitest';
import { lockdown } from './lockdown.ts';

/** A stand-in for a worker global scope, with APIs on the prototype like the real thing. */
function fakeScope() {
  class WorkerGlobalScope {
    fetch() {
      return 'network!';
    }
    get indexedDB() {
      return 'idb!';
    }
  }
  const scope = Object.create(WorkerGlobalScope.prototype) as Record<string, unknown>;
  Object.assign(scope, {
    XMLHttpRequest: function XMLHttpRequest() {},
    WebSocket: function WebSocket() {},
    BroadcastChannel: function BroadcastChannel() {},
    importScripts: () => 'loaded',
    navigator: Object.create({ storage: 'opfs!' }),
    setTimeout,
  });
  return scope;
}

describe('lockdown', () => {
  it('removes network, storage and cross-context APIs, including from prototypes', () => {
    const scope = fakeScope();
    const removed = lockdown(scope, { network: false });
    expect(removed.sort()).toEqual(
      ['BroadcastChannel', 'WebSocket', 'XMLHttpRequest', 'fetch', 'importScripts', 'indexedDB', 'navigator.storage'].sort(),
    );
    expect(() => (scope.fetch as () => void)()).toThrow('fetch is not available to Pipeline OS apps');
    expect(() => (Object.getPrototypeOf(scope) as { fetch: () => void }).fetch()).toThrow(/not available/);
    expect(() => new (scope.WebSocket as new () => unknown)()).toThrow(/WebSocket is not available/);
    expect(() => (scope.indexedDB as { open: () => void }).open()).toThrow(/indexedDB.open is not available/);
    expect(() => (scope.navigator as { storage: { getDirectory: () => void } }).storage.getDirectory()).toThrow(
      /storage.getDirectory is not available/,
    );
    expect(scope.setTimeout).toBe(setTimeout);
  });

  it('cannot be undone by reassigning', () => {
    const scope = fakeScope();
    lockdown(scope, { network: false });
    scope.fetch = () => 'sneaky';
    expect(() => (scope.fetch as () => void)()).toThrow(/not available/);
    expect(() => Object.defineProperty(scope, 'fetch', { value: () => 'sneaky' })).toThrow(TypeError);
  });

  it('leaves the network alone when granted, but still blocks storage', () => {
    const scope = fakeScope();
    lockdown(scope, { network: true });
    expect((scope.fetch as () => string)()).toBe('network!');
    expect(() => (scope.indexedDB as { open: () => void }).open()).toThrow(/not available/);
  });

  it('lets code look at blocked APIs without throwing, so feature tests and .bind() at import are fine', () => {
    const scope = fakeScope();
    lockdown(scope, { network: false });
    const fetch = scope.fetch as typeof globalThis.fetch;
    expect(typeof fetch).toBe('function');
    const bound = fetch.bind(scope);
    expect(() => bound('/')).toThrow(/fetch is not available/);
    expect(String(fetch)).toBe('[blocked fetch]');
  });
});
