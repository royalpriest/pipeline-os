import {
  array,
  boolean,
  enumOf,
  literal,
  number,
  object,
  record,
  string,
  tagged,
  type Infer,
} from './schema.ts';

export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
export const APP_ID = /^[a-z][a-z0-9-]{0,63}$/;

export const OptionDefSchema = tagged('type', {
  enum: object(
    { type: literal('enum'), values: array(string(), { minItems: 1 }), default: string(), description: string() },
    { optional: ['default', 'description'] },
  ),
  number: object(
    { type: literal('number'), default: number(), min: number(), max: number(), integer: boolean(), description: string() },
    { optional: ['default', 'min', 'max', 'integer', 'description'] },
  ),
  string: object(
    { type: literal('string'), default: string(), description: string() },
    { optional: ['default', 'description'] },
  ),
  boolean: object(
    { type: literal('boolean'), default: boolean(), description: string() },
    { optional: ['default', 'description'] },
  ),
});
export type OptionDef = Infer<typeof OptionDefSchema>;

export const PermissionsSchema = object(
  {
    /** Extra vault types the app may read beyond its piped input. */
    read: array(string()),
    network: boolean(),
    maxMemoryMB: number({ min: 1, integer: true }),
  },
  { optional: ['maxMemoryMB'] },
);
export type Permissions = Infer<typeof PermissionsSchema>;

export const SHA256 = /^[0-9a-f]{64}$/;

/**
 * A file the app needs (model weights, a WASM runtime). The kernel downloads
 * it, checks the hash, caches it on the device and hands it to the app as a
 * Blob; apps themselves never touch the network. `url` may be absolute or a
 * same-origin path.
 *
 * `load`: `init` (the default) assets arrive in the `init` message;
 * `request` assets are fetched only when the app asks for them (e.g. GPU
 * weights on a machine with a GPU), so nobody downloads files they won't use.
 */
export const AssetSchema = object(
  {
    url: string({ minLength: 1 }),
    sha256: string({ pattern: SHA256 }),
    bytes: number({ min: 0, integer: true }),
    load: enumOf(['init', 'request']),
  },
  { optional: ['load'] },
);
export type Asset = Infer<typeof AssetSchema>;

export const ManifestSchema = object(
  {
    id: string({ pattern: APP_ID }),
    version: string({ pattern: SEMVER }),
    name: string(),
    description: string(),
    entry: string({ minLength: 1 }),
    kind: enumOf(['worker', 'iframe']),
    input: string({ minLength: 1 }),
    output: string({ minLength: 1 }),
    options: record(OptionDefSchema),
    permissions: PermissionsSchema,
    runs: enumOf(['local', 'cloud']),
    assets: record(AssetSchema),
  },
  { optional: ['name', 'description', 'options', 'assets'], description: 'Pipeline OS app manifest (pipe.json)' },
);
export type Manifest = Infer<typeof ManifestSchema>;
