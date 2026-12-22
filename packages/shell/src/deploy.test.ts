import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('packages/shell/vercel.json', () => {
  it('sends the app workers the same CSP as the dev and preview servers', () => {
    const csp = /export const WORKER_CSP = "([^"]+)"/.exec(read('packages/shell/vite.config.ts'))?.[1];
    const vercel = JSON.parse(read('packages/shell/vercel.json')) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
    const rule = vercel.headers.find((h) => h.source.includes('sandbox.worker'));
    expect(csp).toBeTruthy();
    expect(rule?.headers.find((h) => h.key === 'Content-Security-Policy')?.value).toBe(csp);
  });
});
