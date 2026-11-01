/**
 * Layout for the family-tree view: an item's ancestors and descendants as a
 * top-down graph, oldest generation first. Framework-free so it can be
 * tested on its own.
 *
 *  - Rows are generations: a node sits one row below its furthest parent
 *    (longest path), so every edge points down. Long pipelines grow
 *    downwards, where there is room; fan-out spreads sideways.
 *  - Within a row, nodes go under the middle of their parents (sorted by
 *    that, which keeps lines from crossing in the usual shapes; ties go to
 *    the older item), then parents are centred over their children. Overlaps
 *    are pushed apart after each pass.
 */

export interface TreeNode {
  id: string;
  createdAt: number;
}

export interface TreeEdge {
  parent: string;
  child: string;
}

export interface Placed<N extends TreeNode> {
  node: N;
  /** Row: 0 for the oldest generation shown. */
  generation: number;
  /** Left-to-right position within the generation. */
  slot: number;
  x: number;
  y: number;
}

export interface Layout<N extends TreeNode> {
  nodes: Placed<N>[];
  /** `skip`: the edge jumps generations (e.g. clips that also read the source video). */
  edges: { parent: string; child: string; path: string; skip: boolean }[];
  width: number;
  height: number;
}

export interface Sizes {
  nodeWidth: number;
  nodeHeight: number;
  gapX: number;
  gapY: number;
}

export const DEFAULT_SIZES: Sizes = { nodeWidth: 230, nodeHeight: 64, gapX: 16, gapY: 40 };

export function layoutTree<N extends TreeNode>(input: N[], allEdges: TreeEdge[], sizes: Sizes = DEFAULT_SIZES): Layout<N> {
  const byId = new Map<string, N>();
  for (const n of input) byId.set(n.id, n);
  const nodes = [...byId.values()];
  // Only edges between nodes we have, once each.
  const seen = new Set<string>();
  const edges = allEdges.filter((e) => {
    const k = `${e.parent}>${e.child}`;
    if (seen.has(k) || !byId.has(e.parent) || !byId.has(e.child) || e.parent === e.child) return false;
    seen.add(k);
    return true;
  });
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  for (const e of edges) {
    parentsOf.set(e.child, [...(parentsOf.get(e.child) ?? []), e.parent]);
    childrenOf.set(e.parent, [...(childrenOf.get(e.parent) ?? []), e.child]);
  }

  // Generations by longest path, in topological order (Kahn). Lineage is a
  // DAG by construction (parents must exist before children), but guard
  // against cycles anyway by placing leftovers after everything else.
  const gen = new Map<string, number>();
  const indegree = new Map(nodes.map((n) => [n.id, parentsOf.get(n.id)?.length ?? 0]));
  const queue = nodes.filter((n) => indegree.get(n.id) === 0).sort(byAge).map((n) => n.id);
  for (const id of queue) gen.set(id, 0);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i] as string;
    for (const c of childrenOf.get(id) ?? []) {
      gen.set(c, Math.max(gen.get(c) ?? 0, (gen.get(id) ?? 0) + 1));
      const left = (indegree.get(c) ?? 1) - 1;
      indegree.set(c, left);
      if (left === 0) queue.push(c);
    }
  }
  const deepest = Math.max(0, ...gen.values());
  for (const n of nodes) if (!gen.has(n.id)) gen.set(n.id, deepest + 1);

  const rows: N[][] = [];
  for (const n of nodes) (rows[gen.get(n.id) as number] ??= []).push(n);

  const { nodeWidth: w, nodeHeight: h, gapX, gapY } = sizes;
  const step = w + gapX;
  const x = new Map<string, number>();
  const centre = (id: string) => (x.get(id) as number) + w / 2;
  const mean = (ids: string[]) => ids.reduce((s, id) => s + centre(id), 0) / ids.length - w / 2;

  /** Lay a row out in order at the wanted x's, pushing overlaps apart, then re-centring the row on what it wanted. */
  const place = (row: N[], want: (n: N) => number | undefined) => {
    const wanted = row.map((n, i) => want(n) ?? i * step);
    const order = row.map((n, i) => ({ n, at: wanted[i] as number })).sort((a, b) => a.at - b.at || byAge(a.n, b.n));
    let last = Number.NEGATIVE_INFINITY;
    const placed = order.map(({ n, at }) => {
      const px = Math.max(at, last + step);
      last = px;
      return { n, px, at };
    });
    // Pushing only ever moves nodes right; shift back so the row's average error is zero.
    const drift = placed.reduce((s, p) => s + (p.px - p.at), 0) / placed.length;
    for (const p of placed) x.set(p.n.id, p.px - drift);
    row.splice(0, row.length, ...placed.map((p) => p.n));
  };

  // Down: oldest generation in age order, then each node under its parents.
  rows.forEach((row, g) => {
    if (!row) return;
    if (g === 0) place(row.sort(byAge), () => undefined);
    else place(row, (n) => {
      const ps = (parentsOf.get(n.id) ?? []).filter((p) => x.has(p) && (gen.get(p) as number) < g);
      return ps.length ? mean(ps) : undefined;
    });
  });
  // Up: centre parents over their children (leaves stay put).
  for (let g = rows.length - 2; g >= 0; g--) {
    const row = rows[g];
    if (!row) continue;
    place(row, (n) => {
      const cs = (childrenOf.get(n.id) ?? []).filter((c) => (gen.get(c) as number) > g);
      return cs.length ? mean(cs) : x.get(n.id);
    });
  }

  const minX = Math.min(...nodes.map((n) => x.get(n.id) as number));
  const placed: Placed<N>[] = [];
  const pos = new Map<string, { x: number; y: number }>();
  rows.forEach((row, g) =>
    row?.forEach((n, slot) => {
      const p = { x: (x.get(n.id) as number) - minX, y: g * (h + gapY) };
      pos.set(n.id, p);
      placed.push({ node: n, generation: g, slot, ...p });
    }),
  );

  // Edges between neighbouring generations run bottom to top. Edges that
  // skip generations would run behind the nodes in between, so they leave
  // from the right side and bow out further the more they skip.
  let reach = Math.max(w, ...placed.map((p) => p.x + w));
  const drawn = edges.map((e) => {
    const a = pos.get(e.parent) as { x: number; y: number };
    const b = pos.get(e.child) as { x: number; y: number };
    const span = (gen.get(e.child) as number) - (gen.get(e.parent) as number);
    if (span <= 1) {
      const x1 = a.x + w / 2;
      const y1 = a.y + h;
      const x2 = b.x + w / 2;
      const y2 = b.y;
      const mid = (y1 + y2) / 2;
      return { ...e, skip: false, path: `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}` };
    }
    const x1 = a.x + w;
    const y1 = a.y + h / 2;
    const x2 = b.x + w;
    const y2 = b.y + h / 2;
    const bow = Math.max(x1, x2) + 24 + 14 * span;
    reach = Math.max(reach, bow);
    return { ...e, skip: true, path: `M ${x1} ${y1} C ${bow} ${y1}, ${bow} ${y2}, ${x2} ${y2}` };
  });

  return { nodes: placed, edges: drawn, width: reach, height: rows.length * h + (rows.length - 1) * gapY };
}

const byAge = (a: TreeNode, b: TreeNode) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
