import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '../pipe.json' with { type: 'json' };
import { CAPTION_FAMILY, FONT_ASSET, FONT_STACK, loadCaptionFont } from './font.ts';

describe('bundled caption font', () => {
  const asset = manifest.assets[FONT_ASSET as keyof typeof manifest.assets];
  const pkgDir = dirname(createRequire(import.meta.url).resolve('inter-ui/package.json'));
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { version: string; license: string };

  it('is pinned to the file the shell serves, from the installed inter-ui', () => {
    const m = /^\/vendor\/inter-ui@([^/]+)\/(.+)$/.exec(asset.url);
    expect(m?.[1]).toBe(pkg.version);
    const bytes = readFileSync(join(pkgDir, m?.[2] ?? ''));
    expect(bytes.byteLength).toBe(asset.bytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256);
    expect(pkg.license).toBe('OFL-1.1');
  });

  it('arrives with init (it is small) and comes first in the font stack', () => {
    expect(asset).not.toHaveProperty('load');
    expect(asset.bytes).toBeLessThan(200_000);
    expect(FONT_STACK.startsWith(`"${CAPTION_FAMILY}"`)).toBe(true);
  });
});

describe('loadCaptionFont', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('registers the font from its bytes, weight 900, without fetching', async () => {
    const made: { family: string; source: unknown; desc: unknown; loaded: boolean }[] = [];
    vi.stubGlobal(
      'FontFace',
      class {
        loaded = false;
        constructor(
          public family: string,
          public source: unknown,
          public desc: unknown,
        ) {
          made.push(this);
        }
        async load() {
          this.loaded = true;
          return this;
        }
      },
    );
    const added: unknown[] = [];
    await loadCaptionFont(new Blob([new Uint8Array([1, 2, 3])]), { add: (f) => added.push(f) });
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ family: CAPTION_FAMILY, desc: { weight: '900', style: 'normal' }, loaded: true });
    expect(made[0]?.source).toBeInstanceOf(ArrayBuffer);
    expect(added).toEqual(made);
  });

  it('says so when the browser has no fonts in workers', async () => {
    await expect(loadCaptionFont(new Blob([]), undefined)).rejects.toThrow(/cannot load fonts/);
  });
});
