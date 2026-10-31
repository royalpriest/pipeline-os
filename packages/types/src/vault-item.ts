export interface ProducedBy {
  app: string;
  version: string;
  runId: string;
}

export interface VaultItem {
  /** uuid */
  id: string;
  /** Catalogue type reference, e.g. "Transcript" or "Highlight[]". */
  type: string;
  /** Human name for source files (`vault:hello.txt`). */
  name?: string;
  /** Small JSON payloads. */
  data?: unknown;
  /** OPFS path for large files. */
  blobRef?: string;
  /** Input item ids (lineage). */
  parents: string[];
  producedBy?: ProducedBy;
  createdAt: number;
}
