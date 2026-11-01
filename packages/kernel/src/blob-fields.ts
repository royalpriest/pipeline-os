/**
 * Files inside JSON items. Apps send and receive files as `blob` fields
 * (a Blob, e.g. a rendered clip inside a Clip); the vault stores them in
 * blob storage and keeps a `blobRef` path in the item instead. Apps never
 * see storage paths and never touch storage themselves.
 */

import { isPlainObject } from '@pipeline-os/types';

/**
 * Copy `data`, writing every `blob` field to storage under `prefix` and
 * replacing it with `blobRef`. Returns the copy and the paths written (so a
 * failed store can clean up).
 */
export async function externalizeBlobs(
  data: unknown,
  prefix: string,
  write: (path: string, blob: Blob) => Promise<void>,
): Promise<{ data: unknown; written: string[] }> {
  const written: string[] = [];
  const walk = async (v: unknown): Promise<unknown> => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const x of v) out.push(await walk(x));
      return out;
    }
    if (!isPlainObject(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === 'blob' && x instanceof Blob) {
        const path = `${prefix}/${written.length}`;
        await write(path, x);
        written.push(path);
        out.blobRef = path;
      } else {
        out[k] = await walk(x);
      }
    }
    return out;
  };
  return { data: await walk(data), written };
}

/** The reverse: give every object with a `blobRef` (and no `blob`) its Blob back. */
export async function internalizeBlobs(data: unknown, read: (path: string) => Promise<Blob>): Promise<unknown> {
  if (Array.isArray(data)) {
    const out: unknown[] = [];
    for (const x of data) out.push(await internalizeBlobs(x, read));
    return out;
  }
  if (!isPlainObject(data)) return data;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(data)) out[k] = await internalizeBlobs(x, read);
  if (typeof out.blobRef === 'string' && !(out.blob instanceof Blob)) out.blob = await read(out.blobRef);
  return out;
}
