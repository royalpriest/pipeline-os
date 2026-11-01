import { createReadStream, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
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
 * model hub: today the ONNX Runtime WASM binary transcribe pins, at
 * /vendor/onnxruntime-web@<version>/<file>. The kernel fetches it, checks
 * its hash and hands it to the app.
 */
function vendorAssets(): Plugin {
  const fromTranscribe = createRequire(createRequire(import.meta.url).resolve('../../apps/transcribe/package.json'));
  const ortDist = dirname(createRequire(fromTranscribe.resolve('@huggingface/transformers')).resolve('onnxruntime-web'));
  const files = new Map<string, string>();
  for (const asset of Object.values(transcribeManifest.assets)) {
    const m = /^\/vendor\/onnxruntime-web@[^/]+\/([\w.-]+)$/.exec(asset.url);
    if (m) files.set(asset.url, join(ortDist, m[1] as string));
  }
  return {
    name: 'pipeline-os:vendor-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.split('?')[0] ?? '');
        if (!file) return next();
        res.setHeader('Content-Type', 'application/wasm');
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
