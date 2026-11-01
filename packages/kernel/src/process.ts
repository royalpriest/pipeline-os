/**
 * The in-memory process table behind `ps` and `kill`. One process per app
 * step. Every vault read and write, and every dropped message, is logged.
 */

export type ProcessStatus = 'starting' | 'running' | 'done' | 'failed' | 'killed' | 'cancelled';

export const isTerminal = (s: ProcessStatus): boolean => s !== 'starting' && s !== 'running';

export interface LogEntry {
  t: number;
  kind: 'read' | 'write' | 'dropped' | 'status' | 'error';
  message: string;
  itemId?: string;
}

export interface ProcessInfo {
  /** Per-step run id; also `producedBy.runId` on the step's output. */
  runId: string;
  pipelineRunId: string;
  /** Position in the pipeline, counted from 1 (the source is step 1). */
  step: number;
  app: string;
  version: string;
  status: ProcessStatus;
  progress?: { pct: number; note?: string };
  error?: string;
  startedAt: number;
  endedAt?: number;
  chunksIn: number;
  chunksOut: number;
  /** Most chunks that ever waited in this step's input queue (bounded by flow control). */
  queuePeak?: number;
  /** Vault item ids read (the piped input) and written (the output). */
  reads: string[];
  writes: string[];
  log: LogEntry[];
}

const MAX_LOG = 200;

export class ProcessTable {
  readonly #procs = new Map<string, ProcessInfo>();
  readonly #killers = new Map<string, () => void>();
  readonly #listeners = new Set<() => void>();
  readonly #pipelineSeq = new Map<string, number>();
  #snapshot: readonly ProcessInfo[] = [];

  create(p: Omit<ProcessInfo, 'status' | 'startedAt' | 'chunksIn' | 'chunksOut' | 'reads' | 'writes' | 'log'>): ProcessInfo {
    const info: ProcessInfo = {
      ...p,
      status: 'starting',
      startedAt: Date.now(),
      chunksIn: 0,
      chunksOut: 0,
      reads: [],
      writes: [],
      log: [],
    };
    if (!this.#pipelineSeq.has(p.pipelineRunId)) this.#pipelineSeq.set(p.pipelineRunId, this.#pipelineSeq.size);
    this.#procs.set(p.runId, info);
    this.#changed();
    return info;
  }

  get(runId: string): ProcessInfo | undefined {
    return this.#procs.get(runId);
  }

  /** Newest pipeline first, steps in pipeline order. Stable identity between changes, for React's useSyncExternalStore. */
  list(): readonly ProcessInfo[] {
    return this.#snapshot;
  }

  update(runId: string, patch: Partial<Omit<ProcessInfo, 'runId'>>): void {
    const p = this.#procs.get(runId);
    if (!p) return;
    if (patch.status && patch.status !== p.status) {
      if (isTerminal(p.status)) return; // final states are final
      this.log(runId, { kind: 'status', message: `${p.status} → ${patch.status}` }, false);
      if (isTerminal(patch.status)) {
        patch.endedAt ??= Date.now();
        this.#killers.delete(runId);
      }
    }
    this.#procs.set(runId, { ...p, ...patch, log: this.#procs.get(runId)?.log ?? p.log });
    this.#changed();
  }

  log(runId: string, entry: Omit<LogEntry, 't'>, notify = true): void {
    const p = this.#procs.get(runId);
    if (!p) return;
    const log = [...p.log, { t: Date.now(), ...entry }];
    if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
    this.#procs.set(runId, { ...p, log });
    if (notify) this.#changed();
  }

  /** Register how to stop a process; the runtime does this when it starts one. */
  onKill(runId: string, kill: () => void): void {
    this.#killers.set(runId, kill);
  }

  /** Kill a running process. Returns false if it is unknown or already finished. */
  kill(runId: string): boolean {
    const kill = this.#killers.get(runId);
    if (!kill) return false;
    kill();
    return true;
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  #changed(): void {
    const seq = (p: ProcessInfo) => this.#pipelineSeq.get(p.pipelineRunId) ?? 0;
    this.#snapshot = [...this.#procs.values()].sort((a, b) => seq(b) - seq(a) || a.step - b.step);
    for (const fn of this.#listeners) fn();
  }
}
