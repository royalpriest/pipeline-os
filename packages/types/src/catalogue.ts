import { array, blob, enumOf, number, object, string, type Issue, type Schema } from './schema.ts';

/**
 * The shared type catalogue. Types are the product: two apps connect only if
 * one's output type matches the other's input type, so every name here is a
 * public contract. Bump `version` (the major) for breaking shape changes.
 */

export type Storage = 'json' | 'blob';

export interface TypeDef {
  name: string;
  /** Major version of the shape. */
  version: number;
  description: string;
  /** `json` items live in IndexedDB; `blob` items stream bytes into OPFS. */
  storage: Storage;
  /** Shape of one value (for `X[]`, of one element). */
  value: Schema<unknown>;
  /**
   * For `json` scalar types: how many chunks make one value. `concat` joins
   * string chunks (Text), `single` requires exactly one chunk.
   */
  combine: 'concat' | 'single' | 'bytes';
}

/**
 * A piece of a file. Stored files reach the next app as one Blob (a cheap
 * handle the app can read any part of); apps that produce bytes as they
 * go send Uint8Array chunks.
 */
const bytes: Schema<Uint8Array | Blob> = {
  check(v, path, issues: Issue[]) {
    if (v instanceof Uint8Array || v instanceof Blob) return true;
    issues.push({ path, message: 'expected a Blob or Uint8Array' });
    return false;
  },
  json: () => ({ description: 'binary: a Blob or Uint8Array chunk, not JSON' }),
};

const seconds = number({ min: 0 });

/** One spoken word, with its own time (from Whisper's cross-attention alignment). */
export const TranscriptWord = object({ start: seconds, end: seconds, text: string() });

/** Roughly a sentence. `words`, when present, are the segment's words with their own times. */
export const TranscriptSegment = object(
  { start: seconds, end: seconds, text: string(), words: array(TranscriptWord) },
  { optional: ['words'] },
);

export const catalogue: readonly TypeDef[] = [
  {
    name: 'Text',
    version: 1,
    description: 'UTF-8 text. Streams as string chunks that concatenate.',
    storage: 'json',
    value: string(),
    combine: 'concat',
  },
  {
    name: 'Number',
    version: 1,
    description: 'A single finite number.',
    storage: 'json',
    value: number(),
    combine: 'single',
  },
  {
    name: 'Video',
    version: 1,
    description: 'A video file, stored in OPFS. Arrives as one Blob (random access) or as byte chunks.',
    storage: 'blob',
    value: bytes,
    combine: 'bytes',
  },
  {
    name: 'Transcript',
    version: 1,
    description: 'Timed text for a media item: segments (about a sentence each), optionally with per-word times.',
    storage: 'json',
    value: object(
      { language: string(), segments: array(TranscriptSegment) },
      { optional: ['language'] },
    ),
    combine: 'single',
  },
  {
    name: 'Highlight',
    version: 1,
    description: 'A scored time range worth cutting, in seconds.',
    storage: 'json',
    value: object(
      { start: seconds, end: seconds, score: number({ min: 0, max: 1 }), title: string(), source: string() },
      { optional: ['title', 'source'] },
    ),
    combine: 'single',
  },
  {
    name: 'Clip',
    version: 1,
    description:
      'A cut from a source video (`source` is its vault item id). Apps send and receive the rendered file as `blob`; the vault stores it as `blobRef`.',
    storage: 'json',
    value: object(
      {
        source: string(),
        start: seconds,
        end: seconds,
        aspect: enumOf(['9:16', '1:1', '16:9']),
        title: string(),
        mime: string(),
        blob: blob(),
        blobRef: string(),
      },
      { optional: ['title', 'mime', 'blob', 'blobRef'] },
    ),
    combine: 'single',
  },
  {
    name: 'File',
    version: 1,
    description:
      'A file for the user to take away (e.g. a ZIP of finished clips). Apps send and receive it as `blob`; the vault stores it as `blobRef`.',
    storage: 'json',
    value: object(
      { name: string({ minLength: 1 }), mime: string(), size: number({ min: 0, integer: true }), blob: blob(), blobRef: string() },
      { optional: ['blob', 'blobRef'] },
    ),
    combine: 'single',
  },
];
