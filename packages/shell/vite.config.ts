import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import captionManifest from '../../apps/caption/pipe.json' with { type: 'json' };
import transcribeManifest from '../../apps/transcribe/pipe.json' with { type: 'json' };

/**
 * App workers get a CSP that forbids every fetch and any script from
 * another origin, so even dynamic import() can't phone home. A worker's CSP
 * comes from its own script response, so the shell page is unaffected.
 * 'wasm-unsafe-eval' lets apps compile WebAssembly (ONNX Runtime, later
 * ffmpeg); it doesn't open any way out of the sandbox.
 * Production hosting must send the same header for these files.
 */
export const WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'";
const isWorkerScript = (url = '') => /sandbox\.worker|worker_file/.test(url);

function workerCsp(): Plugin {
  const middleware = (req: { url?: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    if (isWorkerScript(req.url)) res.setHeader('Content-Security-Policy', WORKER_CSP);
    next();
  };
  return {
    name: 'pipeline-os:worker-csp',
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  };
}

/**
 * Serves app assets that ship with the shell rather than coming from a
 * model hub, at /vendor/<package>@<version>/<path>: the ONNX Runtime WASM
 * binary transcribe pins and the caption font. The kernel fetches them,
 * checks their hashes and hands them to the app. Each file comes from the
 * package the app depends on, and the version in the URL must match it.
 */
function vendorAssets(): Plugin {
  const from = (app: string) => createRequire(createRequire(import.meta.url).resolve(`../../apps/${app}/package.json`));
  const fromTranscribe = from('transcribe');
  const ortRequire = createRequire(fromTranscribe.resolve('@huggingface/transformers'));
  // Where each vendored package's paths start (ONNX Runtime's URLs name files in its dist/).
  const roots: Record<string, { dir: string; version: string }> = {
    'onnxruntime-web': { dir: dirname(ortRequire.resolve('onnxruntime-web')), version: pkgVersion(ortRequire, 'onnxruntime-web') },
    'inter-ui': { dir: dirname(from('caption').resolve('inter-ui/package.json')), version: pkgVersion(from('caption'), 'inter-ui') },
  };
  const files = new Map<string, string>();
  for (const manifest of [transcribeManifest, captionManifest]) {
    for (const asset of Object.values(manifest.assets)) {
      const m = /^\/vendor\/(@?[^@/]+(?:\/[^@/]+)?)@([^/]+)\/([\w./-]+)$/.exec(asset.url);
      if (!m) continue;
      const [, pkg = '', version, path = ''] = m;
      const root = roots[pkg];
      if (!root) throw new Error(`${asset.url}: no vendored package ${pkg}`);
      if (root.version !== version) throw new Error(`${asset.url}: installed ${pkg} is ${root.version}`);
      if (path.split('/').includes('..')) throw new Error(`${asset.url}: bad path`);
      files.set(asset.url, join(root.dir, path));
    }
  }
  return {
    name: 'pipeline-os:vendor-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.split('?')[0] ?? '');
        if (!file) return next();
        res.setHeader('Content-Type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle(_options, bundle) {
      for (const [url, file] of files) this.emitFile({ type: 'asset', fileName: url.slice(1), source: readFileSync(file) });
      // ONNX Runtime's bundle references its .wasm via import.meta.url, so
      // Vite emits a second, hashed copy. Apps get the binary from the
      // kernel as an asset and never fetch it, so drop the 27 MB duplicate.
      for (const name of Object.keys(bundle)) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the bundle is keyed by file name
        if (/^assets\/ort-wasm-.*\.wasm$/.test(name)) delete bundle[name];
      }
    },
  };
}

const CONTENT_TYPES: Record<string, string> = { '.wasm': 'application/wasm', '.woff2': 'font/woff2' };

function pkgVersion(require: NodeJS.Require, pkg: string): string {
  // onnxruntime-web doesn't export its package.json, so find it next to the entry point.
  let dir = dirname(require.resolve(pkg));
  for (;;) {
    try {
      const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; version: string };
      if (json.name === pkg) return json.version;
    } catch {
      // not here; keep going up
    }
    const up = dirname(dir);
    if (up === dir) throw new Error(`can't find ${pkg}'s package.json`);
    dir = up;
  }
}

export default defineConfig({
  plugins: [react(), workerCsp(), vendorAssets()],
  worker: { format: 'es' },
  // Pre-bundle the heavy worker-only dependencies at startup. Otherwise Vite
  // finds them on the first transcribe run, re-optimises and reloads the
  // page, losing the run.
  optimizeDeps: {
    include: [
      '@pipeline-os/app-transcribe > @huggingface/transformers',
      '@pipeline-os/app-transcribe > mediabunny',
      '@pipeline-os/app-cut-shorts > mediabunny',
      '@pipeline-os/app-caption > mediabunny',
    ],
  },
  server: { fs: { allow: ['../..'] } },
});
