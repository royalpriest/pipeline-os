import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { CheckResult, ProcessInfo, RunResult } from '@pipeline-os/kernel';
import type { Lineage } from '@pipeline-os/vault';
import type { VaultItem } from '@pipeline-os/types';
import { kernel, vault } from './kernel.ts';
import { FamilyTree } from './FamilyTree.tsx';
import { elapsed } from './elapsed.ts';
import { Rack } from './Rack.tsx';
import { modulesFromPlan, sketchModules, typeClass, type ModuleSpec } from './rack.ts';
import { parsePipeline } from '@pipeline-os/kernel';
import { ThemeToggle } from './theme.tsx';

const EXAMPLES = [
  'vault:hello.txt | upper | wordcount',
  'vault:hello.txt | wordcount | upper',
  'vault:hello.txt | sleep --ms 30000 | upper',
];

interface Run {
  id: number;
  command: string;
  state: 'checking' | 'refused' | 'running' | 'done' | 'failed' | 'killed';
  errors?: string[];
  pipelineRunId?: string;
  result?: VaultItem;
  lineage?: Lineage;
}

export function App() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [command, setCommand] = useState(EXAMPLES[0] as string);
  const [items, setItems] = useState<VaultItem[]>([]);
  const [treeFor, setTreeFor] = useState<string>();
  const [vaultVersion, setVaultVersion] = useState(0);
  const nextId = useRef(1);
  const procs = useProcs();
  const check = useCheck(command, vaultVersion);
  const active = runs.find((r) => r.command === command.trim() && r.pipelineRunId)?.pipelineRunId;
  const rackProcs = useMemo(
    () => new Map(procs.filter((p) => p.pipelineRunId === active).map((p) => [p.step, p])),
    [procs, active],
  );
  const outputs = useStepOutputs(rackProcs, check);
  const modules = check?.modules ?? [];

  const refreshVault = useCallback(() => {
    setVaultVersion((v) => v + 1);
    void vault.list().then(setItems);
  }, []);
  useEffect(refreshVault, [refreshVault]);

  const update = (id: number, patch: Partial<Run>) =>
    setRuns((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  async function run(text: string) {
    const id = nextId.current++;
    setRuns((rs) => [{ id, command: text, state: 'checking' }, ...rs]);
    const started = await kernel.start(text);
    if (!started.ok) return update(id, { state: 'refused', errors: started.errors });
    update(id, { state: 'running', pipelineRunId: started.pipelineRunId });
    const r: RunResult = await started.done;
    if (r.ok) {
      update(id, { state: 'done', result: r.output, lineage: await vault.lineage(r.output.id) });
    } else {
      update(id, { state: r.status, errors: [`step ${r.step}: ${r.error}`] });
    }
    refreshVault();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (command.trim()) void run(command.trim());
  }

  async function upload(files: FileList | null) {
    for (const f of files ?? []) {
      // Videos stream into blob storage (OPFS); text is small enough for IndexedDB.
      if (isVideo(f)) await vault.putBlob({ type: 'Video', name: f.name }, f);
      else await vault.put({ type: 'Text', name: f.name, data: await f.text() });
    }
    refreshVault();
    const video = [...(files ?? [])].find(isVideo);
    if (video) setCommand(`vault:${quote(video.name)} | transcribe | highlights --top 5 | cut-shorts | caption`);
  }

  const steps = [...rackProcs.values()];
  const runMs = steps.length ? Math.max(...steps.map((p) => p.endedAt ?? Date.now())) - Math.min(...steps.map((p) => p.startedAt)) : 0;

  return (
    <main>
      <header className="top">
        <div>
          <div className="brand">
            <b aria-hidden />
            Pipeline OS · local · network off
          </div>
          <h1>
            Pipeline <em>OS</em>
          </h1>
          <p className="tagline">Unix pipes for web apps. Everything runs in this tab and stays on this device.</p>
        </div>
        <div className="top-right">
          <ThemeToggle />
          <dl className="meters">
            <div className="meter">
              <dt>Steps</dt>
              <dd>{modules.length}</dd>
            </div>
            <div className="meter">
              <dt>Run time</dt>
              <dd>{runMs ? elapsed(runMs) : '–'}</dd>
            </div>
            <div className="meter">
              <dt>Uploaded</dt>
              <dd>
                0<span>B</span>
              </dd>
            </div>
          </dl>
        </div>
      </header>

      <form onSubmit={submit} className="prompt">
        <span aria-hidden>patch:</span>
        <input
          aria-label="Pipeline"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          spellCheck={false}
          autoFocus
        />
        <button type="submit" className="primary">
          <svg className="i" viewBox="0 0 24 24" aria-hidden>
            <path d="M7 5l11 7-11 7z" />
          </svg>
          Run
        </button>
      </form>
      <div className="examples">
        Try:
        {EXAMPLES.map((ex) => (
          <button key={ex} type="button" onClick={() => (setCommand(ex), void run(ex))}>
            {ex}
          </button>
        ))}
      </div>

      {modules.length > 0 && (
        <Rack modules={modules} refused={check && !check.ok ? check.errors : undefined} procs={rackProcs} outputs={outputs} preview={preview} />
      )}

      <div className="columns">
        <section aria-label="Output" className="output">
          {treeFor && (
            <FamilyTree itemId={treeFor} version={vaultVersion} preview={preview} onFocus={setTreeFor} onClose={() => setTreeFor(undefined)} />
          )}
          {runs.length === 0 && <p className="muted empty">Run a pipeline to see its result and lineage here.</p>}
          {runs.map((r) => (
            <RunView key={r.id} run={r} onTree={setTreeFor} />
          ))}
        </section>
        <aside>
          <Ps procs={procs} />
          <VaultList items={items} onUpload={upload} onTree={setTreeFor} />
        </aside>
      </div>
      <p className="local">
        <span className="led on" aria-hidden />
        Everything runs in this tab. Nothing leaves your device.
      </p>
    </main>
  );
}

function useProcs() {
  return useSyncExternalStore(
    (fn) => kernel.processes.subscribe(fn),
    () => kernel.processes.list(),
  );
}

type Checked = CheckResult & { modules: ModuleSpec[] };

/** Type-check the patch as it's typed, so the rack shows it before it runs. */
function useCheck(command: string, vaultVersion: number): Checked | undefined {
  const [check, setCheck] = useState<Checked>();
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void checkPatch(command.trim()).then((c) => live && setCheck(c));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [command, vaultVersion]);
  return check;
}

async function checkPatch(text: string): Promise<Checked> {
  try {
    const c = await kernel.check(text);
    if (c.ok) return { ...c, modules: modulesFromPlan(c.plan) };
    // Refused: still draw the patch, so the rack can point at the jacks that don't fit.
    let modules: ModuleSpec[] = [];
    try {
      const pipeline = parsePipeline(text);
      const first = pipeline.steps[0];
      const src = first && 'source' in first ? await vault.resolve(first.source) : undefined;
      modules = sketchModules(pipeline, { name: src?.name, type: src?.type }, (spec) => kernel.registry.resolve(spec));
    } catch {
      // A syntax error: nothing to draw.
    }
    return { ...c, modules };
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)], modules: [] };
  }
}

/** Each finished step's output item (the source is the vault item itself). */
function useStepOutputs(procs: Map<number, ProcessInfo>, check: Checked | undefined): Map<number, VaultItem> {
  const [items, setItems] = useState(new Map<string, VaultItem>());
  const wanted = [...procs.values()].filter((p) => p.status === 'done' && p.writes[0]).map((p) => p.writes[0] as string);
  const key = wanted.join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(wanted.filter((id) => !items.has(id)).map((id) => vault.get(id))).then((got) => {
      if (live && got.some(Boolean)) setItems((m) => new Map([...m, ...got.flatMap((i) => (i ? [[i.id, i] as const] : []))]));
    });
    return () => {
      live = false;
    };
  }, [key]); // the ids are the dependency
  const out = new Map<number, VaultItem>();
  if (check?.ok) out.set(1, check.plan.source.item);
  for (const p of procs.values()) {
    const item = p.writes[0] && items.get(p.writes[0]);
    if (item) out.set(p.step, item);
  }
  return out;
}

function RunView({ run, onTree }: { run: Run; onTree: (id: string) => void }) {
  return (
    <article className={`run ${run.state}`} data-testid="run">
      <div className="cmd">
        <span>$ {run.command}</span>
        <span className={`badge ${run.state}`}>{run.state}</span>
      </div>
      {run.errors && (
        <ul className="errors" role="alert">
          {run.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {run.result && (
        <>
          {run.result.type === 'Transcript' ? (
            <TranscriptView item={run.result} />
          ) : run.result.type === 'Highlight[]' ? (
            <HighlightsView item={run.result} />
          ) : run.result.type === 'Clip[]' ? (
            <ClipsView item={run.result} />
          ) : run.result.type === 'File' ? (
            <FileView item={run.result} />
          ) : (
            <div className="result" data-testid="result">
              <span className={`type t-${typeClass(run.result.type)}`}>{run.result.type}</span> {preview(run.result, 400)}
            </div>
          )}
          {run.lineage && <LineageView lineage={run.lineage} onTree={onTree} />}
        </>
      )}
    </article>
  );
}

interface Segment {
  start: number;
  end: number;
  text: string;
}

function TranscriptView({ item }: { item: VaultItem }) {
  const segments = ((item.data as { segments?: Segment[] } | undefined)?.segments ?? []) as Segment[];
  return (
    <div className="result transcript" data-testid="result">
      <span className="type t-transcript">Transcript</span> {segments.length} segments
      <ol>
        {segments.map((s, i) => (
          <li key={i}>
            <time>{clock(s.start)}</time> {s.text}
          </li>
        ))}
      </ol>
    </div>
  );
}

interface HighlightData {
  start: number;
  end: number;
  score: number;
  title?: string;
}

function HighlightsView({ item }: { item: VaultItem }) {
  const list = (item.data ?? []) as HighlightData[];
  return (
    <div className="result highlights" data-testid="result">
      <span className="type t-highlight">Highlight[]</span> {list.length} highlights, best first
      <ol>
        {list.map((h, i) => (
          <li key={i}>
            <time>
              {clock(h.start)}–{clock(h.end)}
            </time>
            <span className="score" title="score, 0–1">
              {h.score.toFixed(2)}
            </span>
            {h.title}
          </li>
        ))}
      </ol>
    </div>
  );
}

interface ClipData {
  start: number;
  end: number;
  aspect: string;
  title?: string;
  mime?: string;
  blobRef?: string;
}

/** Clips play straight from the vault's blob storage. */
function ClipsView({ item }: { item: VaultItem }) {
  const clips = (item.data ?? []) as ClipData[];
  const [urls, setUrls] = useState<(string | undefined)[]>([]);
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    void Promise.all(
      clips.map((c) =>
        c.blobRef
          ? vault.blobs.read(c.blobRef).then((b) => {
              const url = URL.createObjectURL(b);
              made.push(url);
              return url;
            })
          : undefined,
      ),
    ).then((u) => live && setUrls(u));
    return () => {
      live = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [item.id]); // clips belong to the item, so its id is the dependency
  return (
    <div className="result clips" data-testid="result">
      <div className="tray-h">
        <div>
          <h3 className="tray-title">Out of the tray</h3>
          <p className="muted">
            <span className="type t-clip">Clip[]</span> {clips.length} clips, best first. Add <code>| export</code> to the pipeline to get them
            all in one ZIP, with an .srt caption file each and a clips.csv.
          </p>
        </div>
      </div>
      <div className="slotlip" aria-hidden />
      <ol className="tray">
        {clips.map((c, i) => (
          <li key={i} className="cart">
            <span className="notch" aria-hidden />
            <div className="short">
              {urls[i] ? <video src={urls[i]} controls preload="metadata" data-testid="clip" /> : <div className="clip-placeholder" />}
              <span className="dur">{clock(c.end - c.start)}</span>
            </div>
            <div className="lab">
              <b>#{i + 1}</b>
              {urls[i] && (
                <a href={urls[i]} download={`clip-${i + 1}.mp4`}>
                  <svg className="i" viewBox="0 0 24 24" aria-hidden>
                    <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
                  </svg>
                  Save clip
                </a>
              )}
            </div>
            <p>{c.title}</p>
            <small>
              from {clock(c.start)}–{clock(c.end)} · {c.aspect}
            </small>
          </li>
        ))}
      </ol>
    </div>
  );
}

interface FileData {
  name: string;
  mime: string;
  size: number;
  blobRef?: string;
}

/** A file to take away (e.g. the export ZIP), downloaded straight from blob storage. */
function FileView({ item }: { item: VaultItem }) {
  const file = item.data as FileData;
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let live = true;
    let made: string | undefined;
    if (file.blobRef)
      void vault.blobs.read(file.blobRef).then((b) => {
        made = URL.createObjectURL(b);
        if (live) setUrl(made);
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [item.id]); // the file belongs to the item, so its id is the dependency
  return (
    <div className="result file" data-testid="result">
      <span className="type t-file">File</span> {file.name} ({(file.size / 1e6).toFixed(1)} MB){' '}
      {url && (
        <a href={url} download={file.name} data-testid="download">
          download
        </a>
      )}
    </div>
  );
}

/** The result's family tree, oldest first (an item can have several parents, e.g. clips: highlights + video). */
function LineageView({ lineage, onTree }: { lineage: Lineage; onTree: (id: string) => void }) {
  const chain = [...lineage.ancestors, lineage.item].sort((a, b) => a.createdAt - b.createdAt);
  return (
    <div className="lineage" data-testid="lineage">
      <h3>
        Lineage{' '}
        <button type="button" className="link" onClick={() => onTree(lineage.item.id)} data-testid="open-tree">
          family tree
        </button>
      </h3>
      <ol>
        {chain.map((item) => (
          <li key={item.id}>
            <span className="node">{item.producedBy ? `${item.producedBy.app}@${item.producedBy.version}` : item.name ?? 'source'}</span>
            <span className={`type t-${typeClass(item.type)}`}>{item.type}</span>
            <code title={item.id}>{item.id.slice(0, 8)}</code>
            <span className="muted">{preview(item, 40)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Ps({ procs }: { procs: readonly ProcessInfo[] }) {
  return (
    <section aria-label="Processes">
      <h2>ps</h2>
      {procs.length === 0 ? (
        <p className="muted">No processes yet.</p>
      ) : (
        <table className="ps">
          <thead>
            <tr>
              <th>run</th>
              <th>step</th>
              <th>app</th>
              <th>status</th>
              <th>in/out</th>
              <th>time</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {procs.map((p) => (
              <PsRow key={p.runId} p={p} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function PsRow({ p }: { p: ProcessInfo }) {
  const live = p.status === 'starting' || p.status === 'running';
  return (
    <tr data-testid="ps-row" data-app={p.app} data-status={p.status}>
      <td>
        <code title={p.runId}>{p.runId.slice(0, 8)}</code>
      </td>
      <td>{p.step}</td>
      <td>
        {p.app}@{p.version}
      </td>
      <td title={p.error ?? p.progress?.note}>
        <span className={`badge ${p.status}`}>{p.status}</span>
        {live && p.progress && <progress max={100} value={p.progress.pct} />}
      </td>
      <td>
        {p.chunksIn}/{p.chunksOut}
      </td>
      <td title={p.progress?.note}>{elapsed((p.endedAt ?? Date.now()) - p.startedAt)}</td>
      <td>
        {live && (
          <button type="button" onClick={() => kernel.kill(p.runId)} aria-label={`kill ${p.app}`}>
            kill
          </button>
        )}
      </td>
    </tr>
  );
}

function VaultList({
  items,
  onUpload,
  onTree,
}: {
  items: VaultItem[];
  onUpload: (f: FileList | null) => void;
  onTree: (id: string) => void;
}) {
  return (
    <section aria-label="Vault">
      <h2>vault</h2>
      <label className="upload">
        Add text or video files <input type="file" accept="text/*,.txt,.md,video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.m4v,.webm,.mkv" multiple onChange={(e) => onUpload(e.target.files)} />
      </label>
      <ul className="vault">
        {items.slice(0, 30).map((i) => (
          <li key={i.id}>
            <button type="button" className="link node" onClick={() => onTree(i.id)} title="Show its family tree">
              {i.name ? `vault:${i.name}` : i.producedBy ? `${i.producedBy.app} output` : i.id.slice(0, 8)}
            </button>
            <span className={`type t-${typeClass(i.type)}`}>{i.type}</span>
            <span className="muted">{preview(i, 30)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const isVideo = (f: File) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);
const quote = (name: string) => (/^[^\s|"']+$/.test(name) ? name : JSON.stringify(name));

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}

function preview(item: VaultItem, max: number): string {
  if (item.blobRef) return `[${item.type.toLowerCase()} in blob storage]`;
  if (item.type === 'File') return `${(item.data as FileData).name}`;
  if (item.type === 'Clip[]') return `${((item.data ?? []) as ClipData[]).length} clips`;
  if (item.type === 'Highlight[]') {
    const list = (item.data ?? []) as HighlightData[];
    return list.map((h) => `${clock(h.start)} ${h.title ?? ''}`).join(' · ').slice(0, max);
  }
  if (item.type === 'Transcript') {
    const text = ((item.data as { segments?: Segment[] }).segments ?? []).map((s) => s.text).join(' ');
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }
  const s = typeof item.data === 'string' ? JSON.stringify(item.data) : JSON.stringify(item.data ?? null);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
