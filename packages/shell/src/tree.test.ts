import { describe, expect, it } from 'vitest';
import { DEFAULT_SIZES, layoutTree } from './tree.ts';

const n = (id: string, createdAt: number) => ({ id, createdAt });
const e = (parent: string, child: string) => ({ parent, child });
const at = (l: ReturnType<typeof layoutTree>, id: string) => {
  const p = l.nodes.find((x) => x.node.id === id);
  if (!p) throw new Error(`no node ${id}`);
  return p;
};
const { nodeWidth: w, gapX } = DEFAULT_SIZES;

/** No two nodes in a row may overlap. */
function expectNoOverlap(l: ReturnType<typeof layoutTree>) {
  const rows = new Map<number, number[]>();
  for (const p of l.nodes) rows.set(p.generation, [...(rows.get(p.generation) ?? []), p.x]);
  for (const xs of rows.values()) {
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect((xs[i] as number) - (xs[i - 1] as number)).toBeGreaterThanOrEqual(w + gapX - 1e-9);
  }
}

describe('layoutTree', () => {
  it('stacks a linear pipeline straight down, one generation per row', () => {
    const l = layoutTree([n('video', 1), n('transcript', 2), n('highlights', 3), n('clips', 4)], [
      e('video', 'transcript'),
      e('transcript', 'highlights'),
      e('highlights', 'clips'),
    ]);
    expect(['video', 'transcript', 'highlights', 'clips'].map((id) => at(l, id).generation)).toEqual([0, 1, 2, 3]);
    expect(new Set(l.nodes.map((p) => p.x)).size).toBe(1);
    expect(l.width).toBe(w);
    expect(l.edges).toHaveLength(3);
  });

  it('places a node one generation after its furthest parent (clips read the video too)', () => {
    // clips have two parents: highlights (generation 2) and the video itself (generation 0).
    const l = layoutTree([n('video', 1), n('transcript', 2), n('highlights', 3), n('clips', 4)], [
      e('video', 'transcript'),
      e('transcript', 'highlights'),
      e('highlights', 'clips'),
      e('video', 'clips'),
    ]);
    expect(at(l, 'clips').generation).toBe(3);
    // Every edge points down.
    for (const edge of l.edges) expect(at(l, edge.child).generation).toBeGreaterThan(at(l, edge.parent).generation);
    // The video→clips read skips two generations, so it bows out to the right instead of running behind the nodes.
    const read = l.edges.find((x) => x.parent === 'video' && x.child === 'clips');
    expect(read?.skip).toBe(true);
    expect(l.edges.filter((x) => x.skip)).toHaveLength(1);
    expect(l.width).toBeGreaterThan(w);
  });

  it('fans out sideways, oldest first, with the parent centred over its children', () => {
    const l = layoutTree([n('hello', 1), n('upper-b', 5), n('upper-a', 3), n('count', 4)], [
      e('hello', 'upper-a'),
      e('hello', 'upper-b'),
      e('hello', 'count'),
    ]);
    expect(['upper-a', 'count', 'upper-b'].map((id) => at(l, id).slot)).toEqual([0, 1, 2]);
    expect(at(l, 'hello').x).toBeCloseTo(at(l, 'count').x);
    expectNoOverlap(l);
  });

  it('keeps a lone child straight under its parent', () => {
    const l = layoutTree([n('hello', 1), n('upper-a', 2), n('upper-b', 3), n('count', 4)], [
      e('hello', 'upper-a'),
      e('hello', 'upper-b'),
      e('upper-a', 'count'),
    ]);
    expect(at(l, 'count').x).toBeCloseTo(at(l, 'upper-a').x);
    expectNoOverlap(l);
  });

  it('orders a row by its parents to avoid crossings', () => {
    // a1 is left of a2; their children keep that order even though c2 is older.
    const l = layoutTree([n('root', 0), n('a1', 1), n('a2', 2), n('c2', 3), n('c1', 4)], [
      e('root', 'a1'),
      e('root', 'a2'),
      e('a1', 'c1'),
      e('a2', 'c2'),
    ]);
    expect(at(l, 'c1').x).toBeLessThan(at(l, 'c2').x);
    expectNoOverlap(l);
  });

  it('never overlaps nodes in a wide fan-out with uneven grandchildren', () => {
    const kids = Array.from({ length: 6 }, (_, i) => n(`k${i}`, i + 1));
    const l = layoutTree([n('root', 0), ...kids, n('g', 10), n('g2', 11)], [
      ...kids.map((k) => e('root', k.id)),
      e('k5', 'g'),
      e('k5', 'g2'),
    ]);
    expectNoOverlap(l);
    expect(Math.min(...l.nodes.map((p) => p.x))).toBe(0);
  });

  it('ignores edges to nodes it was not given, and duplicates', () => {
    const l = layoutTree([n('a', 1), n('b', 2)], [e('a', 'b'), e('a', 'b'), e('ghost', 'b'), e('b', 'b')]);
    expect(l.edges).toHaveLength(1);
  });

  it('survives a cycle by placing what it cannot order last', () => {
    const l = layoutTree([n('a', 1), n('b', 2), n('c', 3)], [e('a', 'b'), e('b', 'c'), e('c', 'b')]);
    expect(l.nodes).toHaveLength(3);
    expect(at(l, 'a').generation).toBe(0);
  });

  it('sizes the canvas to fit and draws curved edges from bottom to top', () => {
    const l = layoutTree([n('a', 1), n('b', 2)], [e('a', 'b')], { nodeWidth: 100, nodeHeight: 40, gapX: 20, gapY: 10 });
    expect(l.width).toBe(100);
    expect(l.height).toBe(90);
    expect(l.edges[0]).toMatchObject({ skip: false, path: 'M 50 40 C 50 45, 50 45, 50 50' });
  });
});
