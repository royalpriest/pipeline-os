import { catalogue as builtin, type TypeDef } from './catalogue.ts';
import { formatIssues, type Issue } from './schema.ts';

/**
 * A type reference as written in manifests: `Name`, `Name@1`, `Name[]`,
 * `Name@1[]`. Without `@major` it means the catalogue's current major.
 */
export interface TypeRef {
  name: string;
  major?: number;
  array: boolean;
}

const TYPE_REF = /^([A-Z][A-Za-z0-9]*)(?:@(\d+))?(\[\])?$/;

export function parseTypeRef(ref: string): TypeRef | undefined {
  const m = TYPE_REF.exec(ref.trim());
  if (!m) return undefined;
  return { name: m[1] as string, array: Boolean(m[3]), ...(m[2] !== undefined && { major: Number(m[2]) }) };
}

export function formatTypeRef(t: TypeRef): string {
  return `${t.name}${t.major !== undefined ? `@${t.major}` : ''}${t.array ? '[]' : ''}`;
}

export class TypeCatalogue {
  readonly #types = new Map<string, TypeDef>();

  constructor(types: readonly TypeDef[] = builtin) {
    for (const t of types) this.#types.set(t.name, t);
  }

  get(name: string): TypeDef | undefined {
    return this.#types.get(name);
  }

  list(): TypeDef[] {
    return [...this.#types.values()];
  }

  /** Parse and check a reference against the catalogue. */
  resolve(ref: string): { ok: true; type: TypeRef; def: TypeDef } | { ok: false; message: string } {
    const type = parseTypeRef(ref);
    if (!type) return { ok: false, message: `"${ref}" is not a valid type reference (expected e.g. Text, Highlight[], Transcript@1)` };
    const def = this.#types.get(type.name);
    if (!def) return { ok: false, message: `unknown type "${type.name}"` };
    if (type.major !== undefined && type.major !== def.version)
      return { ok: false, message: `type ${type.name}@${type.major} is not in the catalogue (current is @${def.version})` };
    if (type.array && def.storage === 'blob')
      return { ok: false, message: `${type.name}[] is not supported: arrays of blob types are not streamable yet` };
    return { ok: true, type: { ...type, major: def.version }, def };
  }

  /** True when a value of type `output` can be fed to an input of type `input`. */
  compatible(output: string, input: string): boolean {
    const a = this.resolve(output);
    const b = this.resolve(input);
    return a.ok && b.ok && a.type.name === b.type.name && a.type.major === b.type.major && a.type.array === b.type.array;
  }

  /**
   * Check one streamed chunk. For `X[]` a chunk is either one `X` or an
   * array of `X`; for scalars it is one value (or a string piece, for Text).
   */
  checkChunk(ref: string, chunk: unknown): { ok: true } | { ok: false; message: string } {
    const r = this.resolve(ref);
    if (!r.ok) return r;
    const issues: Issue[] = [];
    const { def, type } = r;
    if (type.array) {
      const items = Array.isArray(chunk) ? chunk : [chunk];
      items.forEach((x, i) => def.value.check(x, Array.isArray(chunk) ? `[${i}]` : '', issues));
    } else {
      def.value.check(chunk, '', issues);
    }
    return issues.length ? { ok: false, message: `chunk is not a valid ${ref}: ${formatIssues(issues)}` } : { ok: true };
  }
}

export const defaultCatalogue = new TypeCatalogue();
