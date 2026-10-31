/**
 * Large-file storage. In the browser this is the Origin Private File System
 * (OPFS), which never leaves the device and isn't visible to other origins.
 */
export interface BlobStore {
  write(path: string, data: Blob): Promise<void>;
  read(path: string): Promise<Blob>;
  delete(path: string): Promise<void>;
}

/** OPFS-backed store. Paths are `/`-separated and created on demand. */
export class OpfsBlobStore implements BlobStore {
  readonly #root: Promise<FileSystemDirectoryHandle>;

  constructor(rootName = 'pipeline-os-vault') {
    this.#root = navigator.storage.getDirectory().then((d) => d.getDirectoryHandle(rootName, { create: true }));
  }

  static supported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
  }

  async #file(path: string, create: boolean): Promise<FileSystemFileHandle> {
    const parts = splitPath(path);
    const name = parts.pop() as string;
    let dir = await this.#root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
    return dir.getFileHandle(name, { create });
  }

  async write(path: string, data: Blob): Promise<void> {
    const handle = await this.#file(path, true);
    const writable = await handle.createWritable();
    try {
      await data.stream().pipeTo(writable);
    } catch (err) {
      await writable.abort().catch(() => undefined);
      throw err;
    }
  }

  async read(path: string): Promise<Blob> {
    return (await this.#file(path, false)).getFile();
  }

  async delete(path: string): Promise<void> {
    const parts = splitPath(path);
    const name = parts.pop() as string;
    let dir = await this.#root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    await dir.removeEntry(name);
  }
}

/** In-memory store, for tests and browsers without OPFS. */
export class MemoryBlobStore implements BlobStore {
  readonly #files = new Map<string, Blob>();

  async write(path: string, data: Blob): Promise<void> {
    splitPath(path);
    this.#files.set(path, data);
  }

  async read(path: string): Promise<Blob> {
    const blob = this.#files.get(path);
    if (!blob) throw new Error(`blob not found: ${path}`);
    return blob;
  }

  async delete(path: string): Promise<void> {
    this.#files.delete(path);
  }
}

function splitPath(path: string): string[] {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) throw new Error(`invalid blob path: ${path}`);
  return parts;
}
