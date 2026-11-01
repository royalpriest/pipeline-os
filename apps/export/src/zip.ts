/**
 * A minimal ZIP writer. Entries are "stored" (not compressed): MP4s are
 * already compressed, and storing keeps this small, fast and dependency-free.
 * The archive is assembled as a Blob from parts, so file data isn't copied.
 * Limits: no ZIP64, so under 4 GiB in total and 65,535 entries.
 */

export interface ZipEntry {
  name: string;
  data: Blob;
  modified?: Date;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return ~c >>> 0;
}

/** CRC-32 of a Blob, read in slices so a large clip isn't held twice. */
export async function crc32Blob(blob: Blob, slice = 8 * 1024 * 1024): Promise<number> {
  let crc = 0;
  for (let at = 0; at < blob.size; at += slice) crc = crc32(new Uint8Array(await blob.slice(at, at + slice).arrayBuffer()), crc);
  return crc;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const UTF8_FLAG = 0x0800;
const MAX = 0xffffffff;

export async function zip(entries: ZipEntry[], onProgress?: (done: number, total: number) => void): Promise<Blob> {
  if (entries.length > 0xffff) throw new Error('too many files for a ZIP without ZIP64');
  const names = new Set<string>();
  const parts: BlobPart[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  for (const [i, e] of entries.entries()) {
    if (names.has(e.name)) throw new Error(`duplicate file name in ZIP: ${e.name}`);
    names.add(e.name);
    const name = new TextEncoder().encode(e.name) as Uint8Array<ArrayBuffer>;
    const size = e.data.size;
    if (offset + 30 + name.length + size > MAX) throw new Error('the ZIP would be over 4 GiB, which needs ZIP64');
    const crc = await crc32Blob(e.data);
    const { time, date } = dosDateTime(e.modified ?? new Date());

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // local file header
    local.setUint16(4, 10, true); // version needed (1.0, stored)
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, 0, true); // method: stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name, e.data);

    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); // central directory header
    c.setUint16(4, 0x031e, true); // made by: Unix, 3.0
    c.setUint16(6, 10, true);
    c.setUint16(8, UTF8_FLAG, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, time, true);
    c.setUint16(14, date, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(38, (0o100644 << 16) >>> 0, true); // regular file, rw-r--r--
    c.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(c.buffer), 0);
    entry.set(name, 46);
    central.push(entry);

    offset += 30 + name.length + size;
    onProgress?.(i + 1, entries.length);
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  if (offset + centralSize + 22 > MAX) throw new Error('the ZIP would be over 4 GiB, which needs ZIP64');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
