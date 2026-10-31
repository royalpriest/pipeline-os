import { defaultCatalogue, type Manifest, type Permissions, type TypeCatalogue } from '@pipeline-os/types';

/**
 * Decides what an app may do. Network is off unless the user grants it to
 * that app id; reads are limited to the piped input plus the vault types the
 * manifest lists. (Phase 0 apps only ever see their piped input; `read` is
 * enforced once the protocol grows a vault-read message.)
 */
export class PermissionManager {
  readonly #network = new Set<string>();

  constructor(readonly catalogue: TypeCatalogue = defaultCatalogue) {}

  grantNetwork(appId: string): void {
    this.#network.add(appId);
  }

  revokeNetwork(appId: string): void {
    this.#network.delete(appId);
  }

  hasNetwork(appId: string): boolean {
    return this.#network.has(appId);
  }

  /** Problems that stop this app from running at all. */
  check(m: Manifest): string[] {
    const errors: string[] = [];
    if (m.permissions.network && !this.hasNetwork(m.id))
      errors.push(`${m.id}@${m.version} asks for network access, which is off by default and has not been granted`);
    for (const t of m.permissions.read) {
      const r = this.catalogue.resolve(t);
      if (!r.ok) errors.push(`${m.id}@${m.version} asks to read ${t}: ${r.message}`);
    }
    return errors;
  }

  canRead(m: Manifest, type: string): boolean {
    return [m.input, ...m.permissions.read].some((t) => this.catalogue.compatible(type, t));
  }

  /** The permissions actually handed to the app in `init`. */
  effective(m: Manifest): Permissions {
    return {
      read: [...m.permissions.read],
      network: m.permissions.network && this.hasNetwork(m.id),
      ...(m.permissions.maxMemoryMB !== undefined && { maxMemoryMB: m.permissions.maxMemoryMB }),
    };
  }
}
