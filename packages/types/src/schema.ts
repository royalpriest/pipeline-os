/**
 * A tiny schema library. Each schema validates values at runtime and can
 * describe itself as JSON Schema, so the runtime checks and the published
 * `.json` schemas come from one definition and can't drift apart.
 *
 * Kept dependency-free on purpose: it runs inside the kernel, inside
 * sandboxed workers and under strict CSP (no `new Function`).
 */

export type JsonSchema = Record<string, unknown>;

export interface Issue {
  path: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export interface Schema<T> {
  /** Push issues for `value` at `path`; return true when valid. */
  check(value: unknown, path: string, issues: Issue[]): boolean;
  json(): JsonSchema;
  /** Phantom field for type inference only. */
  readonly _type?: T;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

export function validate<T>(schema: Schema<T>, value: unknown): Result<T> {
  const issues: Issue[] = [];
  return schema.check(value, '', issues) ? { ok: true, value: value as T } : { ok: false, issues };
}

export function formatIssues(issues: Issue[]): string {
  return issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
}

const describe = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;

export function string(opts: { minLength?: number; pattern?: RegExp } = {}): Schema<string> {
  return {
    check(v, path, issues) {
      if (typeof v !== 'string') return fail(issues, path, `expected string, got ${describe(v)}`);
      if (opts.minLength !== undefined && v.length < opts.minLength)
        return fail(issues, path, `must be at least ${opts.minLength} characters`);
      if (opts.pattern && !opts.pattern.test(v)) return fail(issues, path, `must match ${opts.pattern.source}`);
      return true;
    },
    json: () => ({
      type: 'string',
      ...(opts.minLength !== undefined && { minLength: opts.minLength }),
      ...(opts.pattern && { pattern: opts.pattern.source }),
    }),
  };
}

export function number(opts: { min?: number; max?: number; integer?: boolean } = {}): Schema<number> {
  return {
    check(v, path, issues) {
      if (typeof v !== 'number' || !Number.isFinite(v))
        return fail(issues, path, `expected finite number, got ${describe(v)}`);
      if (opts.integer && !Number.isInteger(v)) return fail(issues, path, 'must be an integer');
      if (opts.min !== undefined && v < opts.min) return fail(issues, path, `must be >= ${opts.min}`);
      if (opts.max !== undefined && v > opts.max) return fail(issues, path, `must be <= ${opts.max}`);
      return true;
    },
    json: () => ({
      type: opts.integer ? 'integer' : 'number',
      ...(opts.min !== undefined && { minimum: opts.min }),
      ...(opts.max !== undefined && { maximum: opts.max }),
    }),
  };
}

export function boolean(): Schema<boolean> {
  return {
    check: (v, path, issues) =>
      typeof v === 'boolean' || fail(issues, path, `expected boolean, got ${describe(v)}`),
    json: () => ({ type: 'boolean' }),
  };
}

export function literal<const T extends string | number | boolean>(value: T): Schema<T> {
  return {
    check: (v, path, issues) => v === value || fail(issues, path, `expected ${JSON.stringify(value)}`),
    json: () => ({ const: value }),
  };
}

export function enumOf<const T extends string>(values: readonly T[]): Schema<T> {
  return {
    check: (v, path, issues) =>
      (typeof v === 'string' && (values as readonly string[]).includes(v)) ||
      fail(issues, path, `expected one of ${values.map((x) => JSON.stringify(x)).join(', ')}`),
    json: () => ({ type: 'string', enum: [...values] }),
  };
}

/** A Blob (structured-cloned by reference across postMessage, so large files are cheap to hand over). */
export function blob(): Schema<Blob> {
  return {
    check: (v, path, issues) => v instanceof Blob || fail(issues, path, `expected Blob, got ${describe(v)}`),
    json: () => ({ description: 'Blob (structured clone, not JSON)' }),
  };
}

/** Any JSON-compatible value (or structured-cloneable value, for chunks). */
export function unknown(): Schema<unknown> {
  return { check: () => true, json: () => ({}) };
}

export function array<T>(item: Schema<T>, opts: { minItems?: number } = {}): Schema<T[]> {
  return {
    check(v, path, issues) {
      if (!Array.isArray(v)) return fail(issues, path, `expected array, got ${describe(v)}`);
      if (opts.minItems !== undefined && v.length < opts.minItems)
        return fail(issues, path, `must have at least ${opts.minItems} items`);
      let ok = true;
      v.forEach((x, i) => {
        ok = item.check(x, `${path}[${i}]`, issues) && ok;
      });
      return ok;
    },
    json: () => ({ type: 'array', items: item.json(), ...(opts.minItems !== undefined && { minItems: opts.minItems }) }),
  };
}

export function record<T>(value: Schema<T>): Schema<Record<string, T>> {
  return {
    check(v, path, issues) {
      if (!isPlainObject(v)) return fail(issues, path, `expected object, got ${describe(v)}`);
      let ok = true;
      for (const [k, x] of Object.entries(v)) ok = value.check(x, join(path, k), issues) && ok;
      return ok;
    },
    json: () => ({ type: 'object', additionalProperties: value.json() }),
  };
}

type Shape = Record<string, Schema<unknown>>;
type ObjectOf<S extends Shape, O extends keyof S> = { [K in Exclude<keyof S, O>]: Infer<S[K]> } & {
  [K in O]?: Infer<S[K]>;
};

/**
 * An object with known keys. Unknown keys are rejected unless
 * `additional` is set, so typos in manifests surface early.
 */
export function object<S extends Shape, O extends keyof S = never>(
  shape: S,
  opts: { optional?: readonly O[]; additional?: boolean; description?: string } = {},
): Schema<{ [K in keyof ObjectOf<S, O>]: ObjectOf<S, O>[K] }> {
  const optional = new Set<PropertyKey>(opts.optional ?? []);
  return {
    check(v, path, issues) {
      if (!isPlainObject(v)) return fail(issues, path, `expected object, got ${describe(v)}`);
      let ok = true;
      for (const [k, s] of Object.entries(shape)) {
        if (!(k in v) || v[k] === undefined) {
          if (!optional.has(k)) ok = fail(issues, join(path, k), 'is required');
          continue;
        }
        ok = s.check(v[k], join(path, k), issues) && ok;
      }
      if (!opts.additional) {
        for (const k of Object.keys(v)) if (!(k in shape)) ok = fail(issues, join(path, k), 'is not allowed');
      }
      return ok;
    },
    json: () => ({
      type: 'object',
      ...(opts.description && { description: opts.description }),
      properties: Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.json()])),
      required: Object.keys(shape).filter((k) => !optional.has(k)),
      additionalProperties: Boolean(opts.additional),
    }),
  };
}

/**
 * A union discriminated by a string field (e.g. `type`). Errors point at the
 * matching branch instead of listing every branch's failures.
 */
export function tagged<K extends string, B extends Record<string, Schema<unknown>>>(
  key: K,
  branches: B,
): Schema<Infer<B[keyof B]>> {
  return {
    check(v, path, issues) {
      if (!isPlainObject(v)) return fail(issues, path, `expected object, got ${describe(v)}`);
      const tag = v[key];
      if (typeof tag !== 'string' || !Object.hasOwn(branches, tag))
        return fail(issues, join(path, key), `unknown ${key} ${JSON.stringify(tag)}`);
      return (branches[tag] as Schema<unknown>).check(v, path, issues);
    },
    json: () => ({ oneOf: Object.values(branches).map((b) => b.json()) }),
  };
}

/** First matching schema wins. */
export function anyOf<T extends Schema<unknown>[]>(...schemas: T): Schema<Infer<T[number]>> {
  return {
    check(v, path, issues) {
      const branchIssues: Issue[] = [];
      for (const s of schemas) {
        const local: Issue[] = [];
        if (s.check(v, path, local)) return true;
        branchIssues.push(...local);
      }
      issues.push({ path, message: `matched no alternative (${formatIssues(branchIssues)})` });
      return false;
    },
    json: () => ({ anyOf: schemas.map((s) => s.json()) }),
  };
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function join(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

function fail(issues: Issue[], path: string, message: string): false {
  issues.push({ path, message });
  return false;
}
