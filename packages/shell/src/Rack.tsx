import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ProcessInfo } from '@pipeline-os/kernel';
import type { VaultItem } from '@pipeline-os/types';
import { cablePath, cablesFor, mismatches, typeClass, type ModuleSpec, type Point } from './rack.ts';
import { elapsed } from './elapsed.ts';

interface Props {
  modules: ModuleSpec[];
  /** Why the patch can't run, if the check refused it. */
  refused?: string[];
  /** `ps` rows of the run on the rack, by step. */
  procs: Map<number, ProcessInfo>;
  /** Each step's output, once it has one. */
  outputs: Map<number, VaultItem>;
  preview: (item: VaultItem, max: number) => string;
}

interface Cable {
  d: string;
  type: string;
}

const COLUMN = '(max-width: 700px)';

/**
 * The patch on the text prompt, drawn as hardware: one module per step,
 * jacks coloured by type. Cables stay hidden until you hover, focus or tap
 * a module, so the jacks carry the types and the rack stays calm.
 */
export function Rack({ modules, refused, procs, outputs, preview }: Props) {
  const rack = useRef<HTMLDivElement>(null);
  const [cables, setCables] = useState<Cable[]>([]);
  const [hover, setHover] = useState<number>();

  const measure = useCallback(() => {
    const el = rack.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const at = (id: string): Point | undefined => {
      const h = el.querySelector(`[data-jack="${id}"] .hole`)?.getBoundingClientRect();
      return h && { x: h.left - r.left + h.width / 2, y: h.top - r.top + h.height / 2 };
    };
    const layout = matchMedia(COLUMN).matches ? 'column' : 'row';
    const next: Cable[] = [];
    for (let i = 0; i < modules.length - 1; i++) {
      const a = at(`${i}-out`);
      const b = at(`${i + 1}-in`);
      if (a && b) next.push({ d: cablePath(a, b, layout), type: modules[i]?.outType ?? '' });
    }
    setCables(next);
  }, [modules]);

  useLayoutEffect(() => {
    measure();
    const el = rack.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts.ready.then(measure);
    return () => ro.disconnect();
  }, [measure]);

  const lit = hover === undefined ? [] : cablesFor(hover, modules.length);
  const bad = refused ? mismatches(modules) : [];
  const busyCable = modules.findIndex((m) => isLive(procs.get(m.step))) - 1;
  const cols = modules.map((_, i) => (i === 0 ? '1.2fr' : '1fr')).join(' ');

  return (
    <div
      className="rack"
      ref={rack}
      data-hover={hover}
      data-testid="rack"
      onMouseLeave={() => setHover(undefined)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHover(undefined);
      }}
    >
      <div className="rail" aria-hidden />
      <ol className="mods" style={{ gridTemplateColumns: cols }} aria-label="Patch">
        {modules.map((m, i) => (
          <Module
            badIn={bad.includes(i - 1)}
            badOut={bad.includes(i)}
            key={`${m.step}:${m.serial}`}
            spec={m}
            proc={procs.get(m.step)}
            output={outputs.get(m.step)}
            preview={preview}
            index={i}
            state={hover === undefined ? undefined : i === hover ? 'hot' : Math.abs(i - hover) === 1 ? 'near' : 'dim'}
            onHover={setHover}
          />
        ))}
      </ol>
      <svg className="cables" aria-hidden>
        {cables.map((c, i) => (
          <g
            key={i}
            className={`cg${lit.includes(i) ? ' on' : ''}${bad.includes(i) ? ' bad' : ''}`}
            style={{ color: `var(--t-${typeClass(c.type)})` }}
          >
            <path className="cable" d={c.d} />
            {i === busyCable && <path className="cable sig" d={c.d} />}
          </g>
        ))}
      </svg>
      <div className="rack-foot">
        {refused ? (
          <div className="refuse" role="status" data-testid="rack-refused">
            <b>Patch refused before anything ran.</b> {refused.join(' ')}
          </div>
        ) : (
          <span />
        )}
        <p className="hint">
          <span className="h-desk">Hover a module to see its cables.</span>
          <span className="h-tap">Tap a module to see its cables.</span> Jack colours are the types.
        </p>
      </div>
    </div>
  );
}

const isLive = (p?: ProcessInfo) => p?.status === 'starting' || p?.status === 'running';

function Module({
  spec,
  proc,
  output,
  preview,
  index,
  state,
  onHover,
  badIn,
  badOut,
}: {
  badIn: boolean;
  badOut: boolean;
  spec: ModuleSpec;
  proc?: ProcessInfo;
  output?: VaultItem;
  preview: Props['preview'];
  index: number;
  state?: 'hot' | 'near' | 'dim';
  onHover: (i: number) => void;
}) {
  const status = proc?.status;
  const led = status === 'done' ? 'on' : isLive(proc) ? 'busy' : status === 'failed' || status === 'killed' ? 'bad' : '';
  const time = proc && elapsed((proc.endedAt ?? Date.now()) - proc.startedAt);
  const line = !proc
    ? spec.step === 1
      ? 'source'
      : 'ready'
    : isLive(proc)
      ? `${status}${proc.progress ? ` · ${Math.round(proc.progress.pct)}%` : ''}`
      : `${status} · ${time}`;

  return (
    <li
      className={`mod${state ? ` ${state}` : ''}`}
      tabIndex={0}
      onMouseEnter={() => onHover(index)}
      onFocus={() => onHover(index)}
      data-testid="module"
      data-step={spec.step}
      aria-label={`${spec.title}, ${spec.inType ? `takes ${spec.inType}, ` : ''}gives ${spec.outType}, ${line}`}
    >
      <div className="mh">
        <div>
          <h3>{spec.title}</h3>
          <span className="ser">{spec.serial}</span>
        </div>
        <span className={`led ${led}`} aria-hidden />
      </div>
      <div className="status">{line}</div>
      <Screen spec={spec} proc={proc} output={output} preview={preview} />
      {spec.knobs.length > 0 && (
        <div className="knobs">
          {spec.knobs.map((k) => (
            <div className="knob" key={k.name}>
              <i style={{ ['--r' as string]: `${k.angle}deg` }} aria-hidden />
              <b>{k.label}</b>
              {k.name}
            </div>
          ))}
        </div>
      )}
      <div className="jacks">
        {spec.inType ? <Jack dir="in" type={spec.inType} id={`${index}-in`} bad={badIn} /> : <span />}
        <Jack dir="out" type={spec.outType} id={`${index}-out`} bad={badOut} title={output && `${output.type}: ${preview(output, 80)}`} />
      </div>
    </li>
  );
}

function Jack({ dir, type, id, title, bad }: { dir: 'in' | 'out'; type: string; id: string; title?: string; bad?: boolean }) {
  return (
    <div className={`jack ${dir}${bad ? ' bad' : ''}`} data-jack={id} title={title}>
      <span className={`lbl t-${typeClass(type)}`}>{type}</span>
      <span className="dir">{dir}</span>
      <span className="hole" />
    </div>
  );
}

interface Segment {
  start: number;
  text: string;
}

function Screen({ spec, proc, output, preview }: { spec: ModuleSpec; proc?: ProcessInfo; output?: VaultItem; preview: Props['preview'] }) {
  if (proc && isLive(proc))
    return (
      <div className="screen">
        <div>{proc.progress?.note ?? 'working…'}</div>
        <div className="prog">
          <b style={{ width: `${proc.progress?.pct ?? 4}%` }} />
        </div>
      </div>
    );
  if (proc?.status === 'failed' || proc?.status === 'killed')
    return <div className="screen bad">{proc.error ?? proc.status}</div>;
  if (output) return <div className="screen">{screenFor(output, preview)}</div>;
  return (
    <div className="screen">
      <span className="dim">{spec.inType ? `${spec.inType} → ${spec.outType}` : spec.outType}</span>
    </div>
  );
}

function screenFor(item: VaultItem, preview: Props['preview']) {
  switch (item.type) {
    case 'Transcript': {
      const segs = ((item.data as { segments?: Segment[] } | undefined)?.segments ?? []).slice(0, 4);
      return segs.map((s, i) => (
        <div key={i} className="seg">
          <span className="dim">{clock(s.start)}</span> {s.text}
        </div>
      ));
    }
    case 'Highlight[]': {
      const list = ((item.data ?? []) as { score: number }[]).slice(0, 5);
      return (
        <div className="bars">
          {list.map((h, i) => (
            <div key={i}>
              <span>#{i + 1}</span>
              <s style={{ width: `${Math.round(h.score * 100)}%` }} />
              <span>{h.score.toFixed(2)}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'Number':
      return <div className="big">{String(item.data)}</div>;
    default:
      return <div>{preview(item, 140)}</div>;
  }
}

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}
