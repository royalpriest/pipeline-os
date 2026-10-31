import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * App workers get a CSP that forbids every fetch and any script from
 * another origin, so even dynamic import() can't phone home. A worker's CSP
 * comes from its own script response, so the shell page is unaffected.
 * Production hosting must send the same header for these files.
 */
export const WORKER_CSP = "default-src 'none'; script-src 'self'";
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

export default defineConfig({
  plugins: [react(), workerCsp()],
  worker: { format: 'es' },
  server: { fs: { allow: ['../..'] } },
});
