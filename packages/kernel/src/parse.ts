import type { AppStep, Pipeline, Step } from '@pipeline-os/types';

/**
 * Compile the text shell's syntax to a pipeline file:
 *
 *   vault:stream.mp4 | transcribe | highlights --top 5 | cut-shorts --aspect=9:16
 *
 * Option values stay strings here (`--top 5` → "5"); the registry coerces
 * them using the app's manifest, exactly as it does for canvas pipelines.
 * A bare `--flag` means `true`. Quote values with spaces: `--title "My clip"`.
 */

export class ParseError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}

interface Token {
  text: string;
  pos: number;
  pipe?: boolean;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i] as string;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '|') {
      tokens.push({ text: '|', pos: i, pipe: true });
      i++;
      continue;
    }
    const start = i;
    let text = '';
    while (i < input.length && !/[\s|]/.test(input[i] as string)) {
      const c = input[i] as string;
      if (c === '"' || c === "'") {
        const end = input.indexOf(c, i + 1);
        if (end === -1) throw new ParseError(`unclosed ${c} quote`, i);
        text += input.slice(i + 1, end);
        i = end + 1;
      } else {
        text += c;
        i++;
      }
    }
    tokens.push({ text, pos: start });
  }
  return tokens;
}

export function parsePipeline(input: string, name?: string): Pipeline {
  const tokens = tokenize(input);
  if (!tokens.length) throw new ParseError('empty pipeline', 0);

  const segments: Token[][] = [[]];
  for (const t of tokens) {
    if (t.pipe) segments.push([]);
    else (segments.at(-1) as Token[]).push(t);
  }

  const steps: Step[] = segments.map((seg, index) => {
    const head = seg[0];
    if (!head) {
      const pipe = tokens.filter((t) => t.pipe)[Math.max(0, index - 1)];
      throw new ParseError(index === 0 ? 'pipeline starts with |' : 'missing app after |', pipe?.pos ?? 0);
    }
    if (head.text.startsWith('vault:')) {
      if (index !== 0) throw new ParseError('a vault source can only be the first step', head.pos);
      if (head.text.length === 'vault:'.length) throw new ParseError('vault: needs a file name', head.pos);
      if (seg.length > 1) throw new ParseError(`unexpected "${seg[1]?.text}" after the source`, seg[1]?.pos ?? head.pos);
      return { source: head.text };
    }
    if (index === 0) throw new ParseError(`pipelines start with a vault source, e.g. vault:hello.txt`, head.pos);
    if (!/^[a-z][a-z0-9-]*(@\S+)?$/.test(head.text))
      throw new ParseError(`"${head.text}" is not a valid app name`, head.pos);
    return parseApp(head.text, seg.slice(1));
  });

  return { ...(name !== undefined && { name }), steps };
}

function parseApp(app: string, args: Token[]): AppStep {
  const options: Record<string, unknown> = {};
  for (let i = 0; i < args.length; i++) {
    const t = args[i] as Token;
    if (!t.text.startsWith('--') || t.text.length === 2)
      throw new ParseError(`unexpected "${t.text}" (options look like --name value)`, t.pos);
    const body = t.text.slice(2);
    const eq = body.indexOf('=');
    const key = eq === -1 ? body : body.slice(0, eq);
    if (!/^[a-zA-Z][\w-]*$/.test(key)) throw new ParseError(`invalid option name "--${key}"`, t.pos);
    if (key in options) throw new ParseError(`--${key} given twice`, t.pos);
    if (eq !== -1) {
      options[key] = body.slice(eq + 1);
      continue;
    }
    const next = args[i + 1];
    if (next && !next.text.startsWith('--')) {
      options[key] = next.text;
      i++;
    } else {
      options[key] = true;
    }
  }
  return Object.keys(options).length ? { app, options } : { app };
}

/** The inverse, for showing a pipeline file in the text shell. */
export function formatPipeline(p: Pipeline): string {
  const q = (v: string) => (/^[^\s|"']+$/.test(v) ? v : JSON.stringify(v));
  return p.steps
    .map((s) => {
      if ('source' in s) return `vault:${q(s.source.slice('vault:'.length))}`;
      const opts = Object.entries(s.options ?? {}).map(([k, v]) => (v === true ? `--${k}` : `--${k} ${q(String(v))}`));
      return [s.app, ...opts].join(' ');
    })
    .join(' | ');
}
