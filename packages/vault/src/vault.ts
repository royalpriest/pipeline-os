import Dexie, { type Table } from 'dexie';
import { parseTypeRef, type VaultItem } from '@pipeline-os/types';
import { MemoryBlobStore, OpfsBlobStore, type BlobStore } from './blobs.ts';

export type NewItem = Omit<VaultItem, 'id' | 'createdAt' | 'parents'> &
  Partial<Pick<VaultItem, 'id' | 'createdAt' | 'parents'>>;

export interface LineageEdge {
  parent: string;
  child: string;
}

export interface Lineage {
  item: VaultItem;
  /** Everything the item was made from, nearest first. */
  ancestors: VaultItem[];
  /** Everything made from the item, nearest first. */
  descendants: VaultItem[];
  edges: LineageEdge[];
}

export interface VaultOptions {
  name?: string;
  blobs?: BlobStore;
  /** Inject an IndexedDB implementation (e.g. fake-indexeddb in tests). */
  indexedDB?: IDBFactory;
  IDBKeyRange?: typeof IDBKeyRange;
}

class VaultDb extends Dexie {
  items!: Table<VaultItem, string>;

  constructor(opts: VaultOptions) {
    super(opts.name ?? 'pipeline-os', {
      ...(opts.indexedDB && { indexedDB: opts.indexedDB }),
      ...(opts.IDBKeyRange && { IDBKeyRange: opts.IDBKeyRange }),
    });
    // `*parents` is a multi-entry index, so "who was made from X" is one lookup.
    this.version(1).stores({ items: 'id, type, name, createdAt, *parents, producedBy.runId' });
  }
}

export class Vault {
  readonly db: VaultDb;
  readonly blobs: BlobStore;

  constructor(opts: VaultOptions = {}) {
    this.db = new VaultDb(opts);
    this.blobs = opts.blobs ?? (OpfsBlobStore.supported() ? new OpfsBlobStore() : new MemoryBlobStore());
  }

  /** Store a JSON item. Parents must already exist, so lineage never dangles. */
  async put(input: NewItem): Promise<VaultItem> {
    const item: VaultItem = {
      ...input,
      id: input.id ?? crypto.randomUUID(),
      parents: input.parents ?? [],
      createdAt: input.createdAt ?? Date.now(),
    };
    if (!parseTypeRef(item.type)) throw new Error(`invalid type "${item.type}"`);
    await this.db.transaction('rw', this.db.items, async () => {
      if (await this.db.items.get(item.id)) throw new Error(`item ${item.id} already exists`);
      const parents = await this.db.items.bulkGet(item.parents);
      const missing = item.parents.filter((_, i) => !parents[i]);
      if (missing.length) throw new Error(`unknown parent item(s): ${missing.join(', ')}`);
      await this.db.items.add(item);
    });
    return item;
  }

  /** Store a large file in blob storage and record it as an item. */
  async putBlob(input: Omit<NewItem, 'blobRef' | 'data'>, blob: Blob): Promise<VaultItem> {
    const id = input.id ?? crypto.randomUUID();
    const blobRef = `blobs/${id}`;
    await this.blobs.write(blobRef, blob);
    try {
      return await this.put({ ...input, id, blobRef });
    } catch (err) {
      await this.blobs.delete(blobRef).catch(() => undefined);
      throw err;
    }
  }

  async readBlob(item: VaultItem): Promise<Blob> {
    if (!item.blobRef) throw new Error(`item ${item.id} has no blob`);
    return this.blobs.read(item.blobRef);
  }

  get(id: string): Promise<VaultItem | undefined> {
    return this.db.items.get(id);
  }

  /** The newest item with this name. */
  async getByName(name: string): Promise<VaultItem | undefined> {
    const items = await this.db.items.where('name').equals(name).sortBy('createdAt');
    return items.at(-1);
  }

  /** Resolve `vault:<name>` or `vault:<id>`. */
  async resolve(ref: string): Promise<VaultItem | undefined> {
    const key = ref.startsWith('vault:') ? ref.slice('vault:'.length) : ref;
    return (await this.getByName(key)) ?? (await this.get(key));
  }

  /** Newest first. */
  async list(filter: { type?: string; limit?: number } = {}): Promise<VaultItem[]> {
    const coll = filter.type
      ? this.db.items.where('type').equals(filter.type)
      : this.db.items.orderBy('createdAt');
    const items = await coll.reverse().sortBy('createdAt');
    return filter.limit ? items.slice(0, filter.limit) : items;
  }

  /** The full family tree of an item: what it came from and what came from it. */
  async lineage(id: string): Promise<Lineage> {
    const item = await this.get(id);
    if (!item) throw new Error(`unknown item ${id}`);
    const edges = new Map<string, LineageEdge>();
    const addEdge = (parent: string, child: string) => edges.set(`${parent}>${child}`, { parent, child });

    const ancestors: VaultItem[] = [];
    const seenUp = new Set([id]);
    let frontier = [item];
    while (frontier.length) {
      const ids = [...new Set(frontier.flatMap((i) => i.parents))].filter((p) => !seenUp.has(p));
      for (const i of frontier) for (const p of i.parents) addEdge(p, i.id);
      const found = (await this.db.items.bulkGet(ids)).filter((x): x is VaultItem => Boolean(x));
      for (const f of found) seenUp.add(f.id);
      ancestors.push(...found);
      frontier = found;
    }

    const descendants: VaultItem[] = [];
    const seenDown = new Set([id]);
    let level = [id];
    while (level.length) {
      const children = await this.db.items.where('parents').anyOf(level).toArray();
      const next: string[] = [];
      for (const c of children) {
        for (const p of c.parents) if (level.includes(p)) addEdge(p, c.id);
        if (seenDown.has(c.id)) continue;
        seenDown.add(c.id);
        descendants.push(c);
        next.push(c.id);
      }
      level = next;
    }

    return { item, ancestors, descendants, edges: [...edges.values()] };
  }

  async clear(): Promise<void> {
    await this.db.items.clear();
  }

  close(): void {
    this.db.close();
  }
}
