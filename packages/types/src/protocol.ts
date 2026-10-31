import { blob, boolean, literal, number, object, record, string, tagged, unknown, type Infer, type Issue, type Result } from './schema.ts';
import { PermissionsSchema } from './manifest.ts';

/**
 * Kernel ↔ app messages, sent with postMessage. Both sides validate every
 * message they receive and drop (and log) anything malformed or unknown.
 *
 * Chunks are structured-cloned, so Text is a string, Video is a Uint8Array.
 * `chunk` is optional only when `done` is true.
 */

export const InitMessage = object({
  type: literal('init'),
  runId: string({ minLength: 1 }),
  options: record(unknown()),
  permissions: PermissionsSchema,
  /** The manifest's `load: init` assets, by name, verified and cached by the kernel. */
  assets: record(blob()),
}, { optional: ['assets'] });
export const InputMessage = object({ type: literal('input'), chunk: unknown(), done: boolean() }, { optional: ['chunk'] });
export const KillMessage = object({ type: literal('kill') });
/** Answer to `request-asset`: the Blob, or why it couldn't be had. */
export const AssetMessage = object(
  { type: literal('asset'), name: string({ minLength: 1 }), blob: blob(), error: string() },
  { optional: ['blob', 'error'] },
);
/** Ask for one of the manifest's assets by name (any `load` mode). */
export const RequestAssetMessage = object({ type: literal('request-asset'), name: string({ minLength: 1 }) });

export const ReadyMessage = object({ type: literal('ready') });
export const OutputMessage = object({ type: literal('output'), chunk: unknown(), done: boolean() }, { optional: ['chunk'] });
export const ProgressMessage = object(
  { type: literal('progress'), pct: number({ min: 0, max: 100 }), note: string() },
  { optional: ['note'] },
);
export const ErrorMessage = object({ type: literal('error'), message: string() });

export const KernelToAppSchema = tagged('type', {
  init: InitMessage,
  input: InputMessage,
  kill: KillMessage,
  asset: AssetMessage,
});
export const AppToKernelSchema = tagged('type', {
  ready: ReadyMessage,
  output: OutputMessage,
  progress: ProgressMessage,
  error: ErrorMessage,
  'request-asset': RequestAssetMessage,
});

export type KernelToApp = Infer<typeof KernelToAppSchema>;
export type AppToKernel = Infer<typeof AppToKernelSchema>;
export type InitMsg = Infer<typeof InitMessage>;

/** Applies to `input`/`output` messages: a chunk-less message must be the final one. */
export function chunkRuleIssue(msg: { chunk?: unknown; done: boolean }): string | undefined {
  return !msg.done && msg.chunk === undefined ? 'chunk is required unless done is true' : undefined;
}

function parseWith<T extends { type: string }>(schema: { check: (v: unknown, p: string, i: Issue[]) => boolean }, raw: unknown): Result<T> {
  const issues: Issue[] = [];
  if (!schema.check(raw, '', issues)) return { ok: false, issues };
  const msg = raw as T & { chunk?: unknown; done?: boolean };
  if ((msg.type === 'input' || msg.type === 'output') && typeof msg.done === 'boolean') {
    const issue = chunkRuleIssue({ chunk: msg.chunk, done: msg.done });
    if (issue) return { ok: false, issues: [{ path: 'chunk', message: issue }] };
  }
  return { ok: true, value: msg };
}

export const parseAppMessage = (raw: unknown): Result<AppToKernel> => parseWith<AppToKernel>(AppToKernelSchema, raw);
export const parseKernelMessage = (raw: unknown): Result<KernelToApp> => parseWith<KernelToApp>(KernelToAppSchema, raw);
