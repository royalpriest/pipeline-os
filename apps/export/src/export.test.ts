import { describe, expect, it } from 'vitest';
import { ManifestSchema, defaultCatalogue, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { clipNames, csv, slug, srtForClip, srtTime } from './files.ts';
import { crc32, crc32Blob, zip } from './zip.ts';

/** Reads a stored-only ZIP back through its central directory, checking every CRC and offset. */
async function unzip(blob: Blob): Promise<Map<string, Uint8Array>> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const v = new DataView(buf.buffer);
  const eocd = buf.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let at = v.getUint32(eocd + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(buf.subarray(at + 46, at + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(v.getUint16(local + 8, true)).toBe(0); // stored
    const data = buf.subarray(local + 30 + v.getUint16(local + 26, true), local + 30 + v.getUint16(local + 26, true) + size);
    expect(crc32(data), name).toBe(crc);
    files.set(name, data);
    at += 46 + nameLen;
  }
  return files;
}

describe('zip', () => {
  it('computes the standard CRC-32', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    // Sliced reading gives the same answer.
    const blob = new Blob([new Uint8Array(1000).map((_, i) => i % 251)]);
    expect(await crc32Blob(blob, 7)).toBe(crc32(new Uint8Array(await blob.arrayBuffer())));
  });

  it('writes an archive whose entries read back byte for byte, with UTF-8 names', async () => {
    const z = await zip([
      { name: 'shorts/01-clip.mp4', data: new Blob([new Uint8Array([0, 1, 2, 255])]) },
      { name: 'shorts/café.srt', data: new Blob(['1\n00:00:00,000 --> 00:00:01,000\nhé\n']) },
      { name: 'shorts/empty.txt', data: new Blob([]) },
    ]);
    expect(z.type).toBe('application/zip');
    const files = await unzip(z);
    expect([...files.keys()]).toEqual(['shorts/01-clip.mp4', 'shorts/café.srt', 'shorts/empty.txt']);
    expect([...(files.get('shorts/01-clip.mp4') as Uint8Array)]).toEqual([0, 1, 2, 255]);
    expect(new TextDecoder().decode(files.get('shorts/café.srt'))).toContain('hé');
    expect(files.get('shorts/empty.txt')?.length).toBe(0);
  });

  it('refuses duplicate names', async () => {
    await expect(zip([{ name: 'a', data: new Blob([]) }, { name: 'a', data: new Blob([]) }])).rejects.toThrow(/duplicate/);
  });
});

describe('file names', () => {
  it('slugs titles safely and short', () => {
    expect(slug('And so my fellow Americans, ask not!')).toBe('and-so-my-fellow-americans-ask-not');
    expect(slug('Café — déjà vu?')).toBe('cafe-deja-vu');
    expect(slug('../../etc/passwd')).toBe('etc-passwd');
    expect(slug('x'.repeat(100)).length).toBeLessThanOrEqual(48);
    expect(slug('a really long title that keeps going and going and going on', 30)).toBe('a-really-long-title-that-keeps');
  });

  it('numbers clips in order and never collides', () => {
    const clips = [
      { start: 0, end: 10, aspect: '9:16', title: 'Same title' },
      { start: 20, end: 30, aspect: '9:16', title: 'Same title' },
      { start: 40, end: 50, aspect: '9:16' },
    ];
    expect(clipNames(clips)).toEqual(['01-same-title', '02-same-title', '03-clip']);
    expect(clipNames(Array.from({ length: 120 }, () => ({ start: 0, end: 1, aspect: '1:1' })))[0]).toBe('001-clip');
  });
});

describe('srt', () => {
  const segments = [
    { start: 10, end: 14, text: 'And so my fellow Americans,' },
    { start: 14, end: 17.5, text: 'ask not what your country can do for you.' },
    { start: 30, end: 32, text: 'Later.' },
  ];

  it('formats SubRip times', () => {
    expect(srtTime(0)).toBe('00:00:00,000');
    expect(srtTime(3723.456)).toBe('01:02:03,456');
  });

  it('writes the segments inside a clip, in clip time, trimmed to the clip', () => {
    expect(srtForClip(segments, { start: 9.7, end: 16 })).toBe(
      '1\n00:00:00,300 --> 00:00:04,300\nAnd so my fellow Americans,\n\n' +
        '2\n00:00:04,300 --> 00:00:06,300\nask not what your country can do for you.\n',
    );
    expect(srtForClip(segments, { start: 50, end: 60 })).toBe('');
  });

  it("leaves out sentences that only touch the clip's padding", () => {
    // A clip of the second sentence with 0.3 s padding either side.
    const srt = srtForClip(segments, { start: 13.7, end: 17.8 });
    expect(srt).toBe('1\n00:00:00,300 --> 00:00:03,800\nask not what your country can do for you.\n');
  });
});

describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csv([['file', 'title'], ['01.mp4', 'Hello, "world"\nagain']])).toBe('file,title\r\n01.mp4,"Hello, ""world""\nagain"\r\n');
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Clip[] → File, no network', () => {
    expect(validate(ManifestSchema, manifest).ok).toBe(true);
    expect(manifest).toMatchObject({ input: 'Clip[]', output: 'File', permissions: { network: false } });
  });

  it('produces a File the catalogue accepts', () => {
    expect(defaultCatalogue.checkChunk('File', { name: 'shorts.zip', mime: 'application/zip', size: 3, blob: new Blob(['abc']) })).toEqual({ ok: true });
  });
});
