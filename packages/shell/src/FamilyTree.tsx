import { useEffect, useMemo, useState } from 'react';
import type { Lineage } from '@pipeline-os/vault';
import type { VaultItem } from '@pipeline-os/types';
import { vault } from './kernel.ts';
import { DEFAULT_SIZES, layoutTree } from './tree.ts';
import { typeClass } from './rack.ts';

interface Props {
  itemId: string;
  /** Bumped when the vault changes, so a new run's outputs appear. */
  version: number;
  preview: (item: VaultItem, max: number) => string;
  onFocus: (id: string) => void;
  onClose: () => void;
}

const label = (i: VaultItem) => (i.producedBy ? `${i.producedBy.app}@${i.producedBy.version}` : i.name ? `vault:${i.name}` : 'source');
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * Everything an item came from and everything made from it, as a graph.
 * Click a node to centre the tree on it.
 */
export function FamilyTree({ itemId, version, preview, onFocus, onClose }: Props) {
  const [lineage, setLineage] = useState<Lineage>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    vault.lineage(itemId).then(
      (l) => live && (setLineage(l), setError(undefined)),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [itemId, version]);

  const layout = useMemo(
    () => lineage && layoutTree([lineage.item, ...lineage.ancestors, ...lineage.descendants], lineage.edges),
    [lineage],
  );
  const { nodeWidth: w, nodeHeight: h } = DEFAULT_SIZES;

  return (
    <section className="family-tree" aria-label="Family tree" data-testid="family-tree">
      <div className="tree-head">
        <h2>Family tree</h2>
        {lineage && (
          <span className="muted">
            {lineage.ancestors.length} ancestors · {lineage.descendants.length} descendants · dashed: also read · click a node to centre on it
          </span>
        )}
        <button type="button" onClick={onClose} aria-label="Close family tree">
          close
        </button>
      </div>
      {error && <p className="errors">{error}</p>}
      {layout && (
        <div className="tree-scroll">
          <div className="tree-canvas" style={{ width: layout.width, height: layout.height }}>
            <svg width={layout.width} height={layout.height} aria-hidden>
              {layout.edges.map((e) => (
                <path
                  key={`${e.parent}>${e.child}`}
                  d={e.path}
                  className={[e.skip ? 'skip' : '', e.parent === itemId || e.child === itemId ? 'near' : ''].join(' ').trim()}
                />
              ))}
            </svg>
            {layout.nodes.map(({ node, x, y }) => (
              <button
                key={node.id}
                type="button"
                className={`tree-node${node.id === itemId ? ' focus' : ''}`}
                style={{ left: x, top: y, width: w, height: h }}
                onClick={() => onFocus(node.id)}
                title={`${node.type} ${node.id}`}
                data-testid="tree-node"
                data-label={label(node)}
              >
                <span className="tree-label">
                  <b>{label(node)}</b>
                  <span className={`type t-${typeClass(node.type)}`}>{node.type}</span>
                </span>
                <span className="muted tree-preview">{preview(node, 34)}</span>
                <span className="muted tree-time">{time(node.createdAt)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
