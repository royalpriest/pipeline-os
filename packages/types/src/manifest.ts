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
  },
  { optional: ['name', 'description', 'options'], description: 'Pipeline OS app manifest (pipe.json)' },
);
export type Manifest = Infer<typeof ManifestSchema>;
