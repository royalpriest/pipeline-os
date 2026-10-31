import {
  ManifestSchema,
  PipelineSchema,
  defaultCatalogue,
  formatIssues,
  isSourceStep,
  validate,
  type Manifest,
  type OptionDef,
  type Pipeline,
  type TypeCatalogue,
  type VaultItem,
} from '@pipeline-os/types';
import type { PermissionManager } from './permissions.ts';
import { maxSatisfying, validRange } from './semver.ts';

/** How to start an app. `url` loads a worker module; `inline` runs in-process (tests). */
export type AppSource = { kind: 'url'; url: string } | { kind: 'inline'; start: (port: MessagePort) => void };

export interface AppEntry {
  manifest: Manifest;
  source: AppSource;
}

export class ManifestError extends Error {
  override name = 'ManifestError';
}

export interface PlannedSource {
  kind: 'source';
  index: number;
  ref: string;
  item: VaultItem;
  outputType: string;
}

export interface PlannedApp {
  kind: 'app';
  /** Index into `pipeline.steps` (0 is the source). */
  index: number;
  entry: AppEntry;
  /** Options after coercion and defaults. */
  options: Record<string, unknown>;
  inputType: string;
  outputType: string;
}

export type PlannedStep = PlannedSource | PlannedApp;

export interface Plan {
  pipeline: Pipeline;
  source: PlannedSource;
  apps: PlannedApp[];
}

export type CheckResult = { ok: true; plan: Plan } | { ok: false; errors: string[] };

export interface CheckContext {
  resolveSource(ref: string): Promise<VaultItem | undefined>;
  permissions?: PermissionManager;
}

const label = (m: Manifest) => `${m.id}@${m.version}`;

export class Registry {
  readonly #apps = new Map<string, Map<string, AppEntry>>();

  constructor(readonly catalogue: TypeCatalogue = defaultCatalogue) {}

  /** Validate and add a manifest. Throws ManifestError with every problem found. */
  register(raw: unknown, source: AppSource): Manifest {
    const r = validate(ManifestSchema, raw);
    if (!r.ok) throw new ManifestError(`invalid manifest: ${formatIssues(r.issues)}`);
    const m = r.value;
    const errors: string[] = [];
    for (const [field, ref] of [['input', m.input], ['output', m.output]] as const) {
      const t = this.catalogue.resolve(ref);
      if (!t.ok) errors.push(`${field}: ${t.message}`);
    }
    for (const [name, def] of Object.entries(m.options ?? {})) {
      if (def.default !== undefined) {
        const c = coerceOption(def, def.default);
        if (!c.ok) errors.push(`options.${name}.default: ${c.message}`);
      }
    }
    if (errors.length) throw new ManifestError(`${label(m)}: ${errors.join('; ')}`);
    const versions = this.#apps.get(m.id) ?? new Map<string, AppEntry>();
    if (versions.has(m.version)) throw new ManifestError(`${label(m)} is already registered`);
    versions.set(m.version, { manifest: m, source });
    this.#apps.set(m.id, versions);
    return m;
  }

  /** `upper`, `upper@^1`, `upper@1.0.0` → the newest matching version. */
  resolve(spec: string): AppEntry | undefined {
    const [id, range = '*'] = splitSpec(spec);
    const versions = this.#apps.get(id);
    if (!versions) return undefined;
    const v = maxSatisfying([...versions.keys()], range);
    return v ? versions.get(v) : undefined;
  }

  list(): AppEntry[] {
    return [...this.#apps.values()].flatMap((v) => [...v.values()]);
  }

  /**
   * Check a whole pipeline without running anything: schema, sources, app
   * versions, options, permissions and — the main event — that every step's
   * input type matches the previous step's output type. Returns every error.
   */
  async check(raw: unknown, ctx: CheckContext): Promise<CheckResult> {
    const r = validate(PipelineSchema, raw);
    if (!r.ok) return { ok: false, errors: [`invalid pipeline: ${formatIssues(r.issues)}`] };
    const pipeline = r.value as Pipeline;
    const errors: string[] = [];
    const [first, ...rest] = pipeline.steps;

    if (!first || !isSourceStep(first)) return { ok: false, errors: ['step 1 must be a vault source, e.g. vault:hello.txt'] };
    const item = await ctx.resolveSource(first.source);
    if (!item) errors.push(`step 1: ${first.source} is not in the vault`);
    const source: PlannedSource | undefined = item && {
      kind: 'source',
      index: 0,
      ref: first.source,
      item,
      outputType: item.type,
    };

    const apps: PlannedApp[] = [];
    // What flows into the next step; undefined once we can't know.
    let prev: { type: string; label: string } | undefined = item && { type: item.type, label: first.source };

    rest.forEach((step, i) => {
      const n = i + 2;
      if (isSourceStep(step)) {
        errors.push(`step ${n}: a vault source can only be the first step`);
        prev = undefined;
        return;
      }
      const [id, range] = splitSpec(step.app);
      if (range !== undefined && !validRange(range)) {
        errors.push(`step ${n}: "${range}" is not a valid version range for ${id}`);
        prev = undefined;
        return;
      }
      const entry = this.resolve(step.app);
      if (!entry) {
        const known = this.#apps.get(id);
        errors.push(
          known
            ? `step ${n}: no version of ${id} matches ${range} (have ${[...known.keys()].join(', ')})`
            : `step ${n}: unknown app "${id}"`,
        );
        prev = undefined;
        return;
      }
      const m = entry.manifest;
      const here = `step ${n} (${label(m)})`;

      if (prev && !this.catalogue.compatible(prev.type, m.input))
        errors.push(`${here} takes ${m.input}, but step ${n - 1} (${prev.label}) outputs ${prev.type}`);
      if (m.kind !== 'worker') errors.push(`${here}: ${m.kind} apps are not supported yet`);
      if (m.runs !== 'local') errors.push(`${here}: cloud steps are opt-in and not available yet`);
      if (ctx.permissions) errors.push(...ctx.permissions.check(m).map((e) => `${here}: ${e}`));

      const opts = resolveOptions(m, step.options ?? {});
      errors.push(...opts.errors.map((e) => `${here}: ${e}`));

      apps.push({ kind: 'app', index: i + 1, entry, options: opts.values, inputType: m.input, outputType: m.output });
      prev = { type: m.output, label: label(m) };
    });

    if (!apps.length && !errors.length) errors.push('the pipeline has no apps to run');
    if (errors.length || !source) return { ok: false, errors };
    return { ok: true, plan: { pipeline, source, apps } };
  }
}

function splitSpec(spec: string): [string, string | undefined] {
  const at = spec.indexOf('@');
  return at === -1 ? [spec, undefined] : [spec.slice(0, at), spec.slice(at + 1)];
}

function resolveOptions(m: Manifest, given: Record<string, unknown>): { values: Record<string, unknown>; errors: string[] } {
  const defs = m.options ?? {};
  const values: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [key, value] of Object.entries(given)) {
    const def = defs[key];
    if (!def) {
      const known = Object.keys(defs);
      errors.push(`unknown option --${key}${known.length ? ` (options: ${known.map((k) => `--${k}`).join(', ')})` : ' (it takes no options)'}`);
      continue;
    }
    const c = coerceOption(def, value);
    if (c.ok) values[key] = c.value;
    else errors.push(`--${key}: ${c.message}`);
  }
  for (const [key, def] of Object.entries(defs)) if (!(key in values) && def.default !== undefined) values[key] = def.default;
  return { values, errors };
}

/** Accept typed values (canvas) or strings (text shell). */
export function coerceOption(def: OptionDef, value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  switch (def.type) {
    case 'number': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, message: `expected a number, got ${JSON.stringify(value)}` };
      if (def.integer && !Number.isInteger(n)) return { ok: false, message: `expected a whole number, got ${n}` };
      if (def.min !== undefined && n < def.min) return { ok: false, message: `must be at least ${def.min}` };
      if (def.max !== undefined && n > def.max) return { ok: false, message: `must be at most ${def.max}` };
      return { ok: true, value: n };
    }
    case 'boolean': {
      const b = value === 'true' ? true : value === 'false' ? false : value;
      return typeof b === 'boolean' ? { ok: true, value: b } : { ok: false, message: `expected true or false, got ${JSON.stringify(value)}` };
    }
    case 'enum':
      return typeof value === 'string' && def.values.includes(value)
        ? { ok: true, value }
        : { ok: false, message: `expected one of ${def.values.join(', ')}, got ${JSON.stringify(value)}` };
    case 'string':
      return typeof value === 'string' ? { ok: true, value } : { ok: false, message: `expected text, got ${JSON.stringify(value)}` };
  }
}
