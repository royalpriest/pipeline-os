/**
 * Just enough semver for `app@range` in pipelines: exact versions, `^`, `~`,
 * partial versions (`1`, `1.2`), `x` wildcards and `*`. Pre-releases only
 * match exact ranges. Written in-house to keep the kernel dependency-free.
 */

export interface Version {
  major: number;
  minor: number;
  patch: number;
  pre?: string;
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseVersion(v: string): Version | undefined {
  const m = VERSION.exec(v.trim());
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), ...(m[4] && { pre: m[4] }) };
}

export function compare(a: Version, b: Version): number {
  return (
    a.major - b.major ||
    a.minor - b.minor ||
    a.patch - b.patch ||
    (a.pre === b.pre ? 0 : a.pre === undefined ? 1 : b.pre === undefined ? -1 : a.pre < b.pre ? -1 : 1)
  );
}

type Bound = { min: Version; max?: Version; exact?: boolean };

const RANGE = /^(\^|~|=)?v?(\d+|x|\*)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([0-9A-Za-z.-]+))?$/;

function parseRange(range: string): Bound | undefined {
  const r = range.trim();
  if (r === '' || r === '*' || r === 'x' || r === 'latest') return { min: { major: 0, minor: 0, patch: 0 } };
  const m = RANGE.exec(r);
  if (!m) return undefined;
  const op = m[1] ?? '';
  const num = (s: string | undefined) => (s === undefined || s === 'x' || s === '*' ? undefined : +s);
  const [major, minor, patch] = [num(m[2]), num(m[3]), num(m[4])];
  if (major === undefined) return { min: { major: 0, minor: 0, patch: 0 } };
  const min: Version = { major, minor: minor ?? 0, patch: patch ?? 0, ...(m[5] && { pre: m[5] }) };

  if (op === '^') {
    const max =
      major > 0 || minor === undefined
        ? { major: major + 1, minor: 0, patch: 0 }
        : minor > 0 || patch === undefined
          ? { major, minor: minor + 1, patch: 0 }
          : { major, minor, patch: patch + 1 };
    return { min, max };
  }
  if (op === '~') {
    const max = minor === undefined ? { major: major + 1, minor: 0, patch: 0 } : { major, minor: minor + 1, patch: 0 };
    return { min, max };
  }
  // Plain or `=`: a full version is exact; a partial one is a wildcard.
  if (minor === undefined) return { min, max: { major: major + 1, minor: 0, patch: 0 } };
  if (patch === undefined) return { min, max: { major, minor: minor + 1, patch: 0 } };
  return { min, exact: true };
}

export function validRange(range: string): boolean {
  return parseRange(range) !== undefined;
}

export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  const b = parseRange(range);
  if (!v || !b) return false;
  if (b.exact) return compare(v, b.min) === 0;
  if (v.pre !== undefined) return false;
  return compare(v, b.min) >= 0 && (!b.max || compare(v, b.max) < 0);
}

export function maxSatisfying(versions: readonly string[], range: string): string | undefined {
  let best: { s: string; v: Version } | undefined;
  for (const s of versions) {
    const v = parseVersion(s);
    if (v && satisfies(s, range) && (!best || compare(v, best.v) > 0)) best = { s, v };
  }
  return best?.s;
}
