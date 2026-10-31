import { defaultCatalogue, type Pipeline, type TypeCatalogue } from '@pipeline-os/types';
import type { Vault } from '@pipeline-os/vault';
import { AssetStore } from './assets.ts';
import { ParseError, parsePipeline } from './parse.ts';
import { PermissionManager } from './permissions.ts';
import { ProcessTable } from './process.ts';
import { Registry, type CheckResult } from './registry.ts';
import { Runtime, type RunResult, type RuntimeOptions } from './runtime.ts';
import type { Launcher } from './sandbox/host.ts';

export interface KernelOptions extends RuntimeOptions {
  vault: Vault;
  launcher: Launcher;
  catalogue?: TypeCatalogue;
  registry?: Registry;
  permissions?: PermissionManager;
  processes?: ProcessTable;
  assets?: AssetStore;
}

export type StartResult =
  | { ok: true; pipeline: Pipeline; pipelineRunId: string; runIds: string[]; done: Promise<RunResult> }
  | { ok: false; errors: string[] };

/** Text-shell syntax or a pipeline file. */
export type PipelineInput = string | Pipeline;

export class Kernel {
  readonly vault: Vault;
  readonly catalogue: TypeCatalogue;
  readonly registry: Registry;
  readonly permissions: PermissionManager;
  readonly processes: ProcessTable;
  readonly assets: AssetStore;
  readonly #runtime: Runtime;

  constructor(opts: KernelOptions) {
    this.vault = opts.vault;
    this.catalogue = opts.catalogue ?? opts.registry?.catalogue ?? defaultCatalogue;
    this.registry = opts.registry ?? new Registry(this.catalogue);
    this.permissions = opts.permissions ?? new PermissionManager(this.catalogue);
    this.processes = opts.processes ?? new ProcessTable();
    this.assets = opts.assets ?? new AssetStore(this.vault.blobs);
    this.#runtime = new Runtime({
      vault: this.vault,
      processes: this.processes,
      launcher: opts.launcher,
      catalogue: this.catalogue,
      permissions: this.permissions,
      assets: this.assets,
      options: opts,
    });
  }

  /** Parse (if text) and type-check without running anything. */
  async check(input: PipelineInput): Promise<CheckResult> {
    let pipeline: Pipeline;
    try {
      pipeline = typeof input === 'string' ? parsePipeline(input) : input;
    } catch (err) {
      if (err instanceof ParseError) return { ok: false, errors: [`syntax error at column ${err.position + 1}: ${err.message}`] };
      throw err;
    }
    return this.registry.check(pipeline, {
      resolveSource: (ref) => this.vault.resolve(ref),
      permissions: this.permissions,
    });
  }

  /** Check, then start. Refuses before anything runs if the check fails. */
  async start(input: PipelineInput): Promise<StartResult> {
    const checked = await this.check(input);
    if (!checked.ok) return checked;
    const { pipelineRunId, runIds, done } = this.#runtime.run(checked.plan);
    return { ok: true, pipeline: checked.plan.pipeline, pipelineRunId, runIds, done };
  }

  /** Start and wait for the result. */
  async run(input: PipelineInput): Promise<RunResult | { ok: false; errors: string[] }> {
    const started = await this.start(input);
    return started.ok ? started.done : started;
  }

  ps() {
    return this.processes.list();
  }

  kill(runId: string): boolean {
    return this.processes.kill(runId);
  }

  /** Kill every running step of a pipeline run. */
  killPipeline(pipelineRunId: string): number {
    return this.processes
      .list()
      .filter((p) => p.pipelineRunId === pipelineRunId)
      .filter((p) => this.processes.kill(p.runId)).length;
  }
}
