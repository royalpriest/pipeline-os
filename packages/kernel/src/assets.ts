import type { Asset } from '@pipeline-os/types';
import type { BlobStore } from '@pipeline-os/vault';

export interface AssetProgress {
  /** Bytes fetched so far across all assets of the request (cached ones count as done). */
  loaded: number;
  total: number;
  /** The asset currently downloading, if any. */
  current?: string;
}

export interface AssetOptions {
  signal?: AbortSignal;
  onProgress?: (p: AssetProgress) => void;
}

export class AssetError extends Error {
  override name = 'AssetError';
}

/**
 * Downloads app assets on the kernel's side of the sandbox, verifies them
 * against the manifest's SHA-256, and caches them in blob storage (OPFS) by
 * hash, so each file is fetched once per device and shared by every app
 * that pins the same bytes.
 */
export class AssetStore {
  readonly #blobs: BlobStore;
  readonly #fetch: typeof fetch;
  readonly #base: string | undefined;
  readonly #inflight = new Map<string, Promise<Blob>>();

  constructor(blobs: BlobStore, opts: { fetch?: typeof fetch; baseUrl?: string } = {}) {
    this.#blobs = blobs;
    this.#fetch = opts.fetch ?? ((...a) => globalThis.fetch(...a));
    this.#base = opts.baseUrl ?? (typeof location === 'undefined' ? undefined : location.href);
  }

  static path(asset: Asset): string {
    return `assets/${asset.sha256}`;
  }

  /** Fetch (or read from cache) every asset. Resolves to Blobs keyed like the input. */
  async getAll(assets: Record<string, Asset>, opts: AssetOptions = {}): Promise<Record<string, Blob>> {
    const entries = Object.entries(assets);
    const total = entries.reduce((n, [, a]) => n + a.bytes, 0);
    let done = 0;
    const out: Record<string, Blob> = {};
    for (const [name, asset] of entries) {
      out[name] = await this.get(name, asset, {
        ...(opts.signal && { signal: opts.signal }),
        onProgress: (p) => opts.onProgress?.({ loaded: done + p.loaded, total, current: name }),
      });
      done += asset.bytes;
      opts.onProgress?.({ loaded: done, total });
    }
    return out;
  }

  async get(name: string, asset: Asset, opts: AssetOptions = {}): Promise<Blob> {
    const cached = await this.#blobs.read(AssetStore.path(asset)).catch(() => undefined);
    if (cached && cached.size === asset.bytes) return cached;

    // Two steps needing the same file share one download.
    let pending = this.#inflight.get(asset.sha256);
    if (!pending) {
      pending = this.#download(name, asset, opts).finally(() => this.#inflight.delete(asset.sha256));
      this.#inflight.set(asset.sha256, pending);
    }
    return pending;
  }

  async #download(name: string, asset: Asset, opts: AssetOptions): Promise<Blob> {
    const url = this.#base ? new URL(asset.url, this.#base).href : asset.url;
    const res = await this.#fetch(url, { ...(opts.signal && { signal: opts.signal }), credentials: 'omit' });
    if (!res.ok || !res.body) throw new AssetError(`could not download ${name}: HTTP ${res.status} from ${url}`);

    const reader = res.body.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as Uint8Array<ArrayBuffer>);
      loaded += value.byteLength;
      if (loaded > asset.bytes) {
        await reader.cancel();
        throw new AssetError(`${name} is larger than the ${asset.bytes} bytes the manifest pins`);
      }
      opts.onProgress?.({ loaded, total: asset.bytes, current: name });
    }
    if (loaded !== asset.bytes) throw new AssetError(`${name} is ${loaded} bytes, but the manifest pins ${asset.bytes}`);

    const blob = new Blob(parts);
    const digest = await sha256Hex(await blob.arrayBuffer());
    if (digest !== asset.sha256) throw new AssetError(`${name} failed its integrity check (sha256 ${digest}, expected ${asset.sha256})`);
    await this.#blobs.write(AssetStore.path(asset), blob);
    return blob;
  }
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
