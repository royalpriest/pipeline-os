import { describe, expect, it, vi } from 'vitest';
import { ProcessTable } from './process.ts';

const base = { pipelineRunId: 'p1', app: 'upper', version: '1.0.0' };

describe('ProcessTable', () => {
  it('lists newest pipeline first, steps in order, with stable identity', () => {
    const t = new ProcessTable();
    t.create({ ...base, runId: 'a', step: 2 });
    t.create({ ...base, runId: 'b', step: 3 });
    t.create({ ...base, pipelineRunId: 'p2', runId: 'c', step: 2 });
    expect(t.list().map((p) => p.runId)).toEqual(['c', 'a', 'b']);
    expect(t.list()).toBe(t.list());
  });

  it('notifies subscribers and keeps terminal states final', () => {
    const t = new ProcessTable();
    const fn = vi.fn();
    const off = t.subscribe(fn);
    t.create({ ...base, runId: 'a', step: 2 });
    t.update('a', { status: 'running' });
    t.update('a', { status: 'killed' });
    t.update('a', { status: 'done' });
    expect(t.get('a')?.status).toBe('killed');
    expect(t.get('a')?.endedAt).toBeTypeOf('number');
    expect(t.get('a')?.log.map((l) => l.message)).toEqual(['starting → running', 'running → killed']);
    off();
    const calls = fn.mock.calls.length;
    t.update('a', { progress: { pct: 1 } });
    expect(fn.mock.calls.length).toBe(calls);
  });

  it('kills through the registered killer only while running', () => {
    const t = new ProcessTable();
    const kill = vi.fn(() => t.update('a', { status: 'killed' }));
    t.create({ ...base, runId: 'a', step: 2 });
    t.onKill('a', kill);
    expect(t.kill('a')).toBe(true);
    expect(t.kill('a')).toBe(false);
    expect(t.kill('unknown')).toBe(false);
    expect(kill).toHaveBeenCalledOnce();
  });

  it('caps the log', () => {
    const t = new ProcessTable();
    t.create({ ...base, runId: 'a', step: 2 });
    for (let i = 0; i < 250; i++) t.log('a', { kind: 'read', message: String(i) });
    expect(t.get('a')?.log).toHaveLength(200);
    expect(t.get('a')?.log[0]?.message).toBe('50');
  });
});
