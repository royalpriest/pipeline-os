import type { AppEntry, Plan } from '@pipeline-os/kernel';
import { isSourceStep, type OptionDef, type Pipeline } from '@pipeline-os/types';

/** CSS class suffix for a type's colour: jacks, cables and type labels share it. */
export function typeClass(type: string): string {
  const base = type.replace(/\[\]$/, '').toLowerCase();
  return ['video', 'transcript', 'highlight', 'clip', 'file', 'text', 'number'].includes(base) ? base : 'other';
}

export interface Knob {
  name: string;
  label: string;
  /** Pointer angle in degrees, -135 (minimum) to 135 (maximum). */
  angle: number;
}

const SWEEP = 135;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const sweep = (t: number) => Math.round(-SWEEP + 2 * SWEEP * clamp(t, 0, 1));

/** Where a knob points for an option's value, so a glance shows low vs high. */
export function knobAngle(def: OptionDef, value: unknown): number {
  switch (def.type) {
    case 'enum': {
      const i = Math.max(0, def.values.indexOf(String(value)));
      return def.values.length > 1 ? sweep(i / (def.values.length - 1)) : 0;
    }
    case 'number': {
      const v = Number(value);
      if (!Number.isFinite(v)) return 0;
      if (def.min !== undefined && def.max !== undefined && def.max > def.min) return sweep((v - def.min) / (def.max - def.min));
      // No range: the default sits at twelve o'clock.
      const d = def.default ?? 0;
      return d > 0 ? sweep(v / (2 * d)) : v > 0 ? 45 : 0;
    }
    case 'boolean':
      return value ? 45 : -SWEEP;
    default:
      return 0;
  }
}

export function knobLabel(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
  return String(value);
}

/** The first few options of an app as knobs, in manifest order. */
export function knobsFor(defs: Record<string, OptionDef> | undefined, values: Record<string, unknown>, max = 3): Knob[] {
  return Object.entries(defs ?? {})
    .slice(0, max)
    .map(([name, def]) => ({ name, label: knobLabel(values[name] ?? def.default ?? ''), angle: knobAngle(def, values[name] ?? def.default) }));
}

export interface ModuleSpec {
  /** Pipeline step, counted from 1 like `ps` (the source is step 1). */
  step: number;
  title: string;
  serial: string;
  inType?: string;
  outType: string;
  knobs: Knob[];
}

/** One rack module per pipeline step: the source, then each app. */
export function modulesFromPlan(plan: Plan): ModuleSpec[] {
  const { source, apps } = plan;
  return [
    { step: 1, title: 'Vault', serial: source.item.name ?? source.ref, outType: source.outputType, knobs: [] },
    ...apps.map((a, i) => ({
      step: i + 2,
      title: a.entry.manifest.name ?? a.entry.manifest.id,
      serial: `${a.entry.manifest.id}@${a.entry.manifest.version}`,
      inType: a.inputType,
      outType: a.outputType,
      knobs: knobsFor(a.entry.manifest.options, a.options),
    })),
  ];
}

export interface Point {
  x: number;
  y: number;
}

/**
 * A patch cable from an out jack to the next in jack. In a row the cable
 * sags below the jacks; in a column (phones) it loops out to the right.
 */
export function cablePath(a: Point, b: Point, layout: 'row' | 'column'): string {
  if (layout === 'row') {
    const sag = 36;
    return `M${a.x} ${a.y} C ${a.x + 6} ${a.y + sag}, ${b.x - 6} ${b.y + sag}, ${b.x} ${b.y}`;
  }
  const g = Math.max(a.x, b.x) + 20;
  return `M${a.x} ${a.y} C ${g} ${a.y + 6}, ${g} ${b.y - 6}, ${b.x} ${b.y}`;
}

/** Steps whose cables show while module `i` (0-based) is hovered: the ones into and out of it. */
export const cablesFor = (i: number, count: number): number[] => [i - 1, i].filter((c) => c >= 0 && c < count - 1);

/**
 * Modules for a patch the type check refused, built from the parsed steps
 * without checking them, so the rack can show where the types don't fit.
 * Unknown apps keep their name with `?` types.
 */
export function sketchModules(
  pipeline: Pipeline,
  source: { name?: string; type?: string },
  resolve: (spec: string) => AppEntry | undefined,
): ModuleSpec[] {
  return pipeline.steps.map((s, i) => {
    if (isSourceStep(s)) return { step: i + 1, title: 'Vault', serial: source.name ?? s.source, outType: source.type ?? '?', knobs: [] };
    const m = resolve(s.app)?.manifest;
    return {
      step: i + 1,
      title: m?.name ?? m?.id ?? s.app,
      serial: m ? `${m.id}@${m.version}` : `${s.app} (not installed)`,
      inType: m?.input ?? '?',
      outType: m?.output ?? '?',
      knobs: m ? knobsFor(m.options, s.options ?? {}) : [],
    };
  });
}

/** Indexes of cables whose two ends carry different types. */
export const mismatches = (mods: ModuleSpec[]): number[] =>
  mods.slice(0, -1).flatMap((m, i) => (m.outType !== mods[i + 1]?.inType ? [i] : []));
