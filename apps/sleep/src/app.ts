import { connect, sleep as wait, type Endpoint } from '@pipeline-os/app-sdk';

/** Text → Text after `ms`, reporting progress. Exists to exercise ps and kill. */
export function sleep(endpoint?: Endpoint): void {
  const app = connect<string, string>(endpoint);
  const chunks: string[] = [];
  app.onInput((chunk) => void chunks.push(chunk));
  app.onEnd(async () => {
    const ms = Number(app.options.ms ?? 10000);
    const tick = Math.max(10, Math.min(250, ms / 20));
    const start = Date.now();
    while (Date.now() - start < ms) {
      app.progress(((Date.now() - start) / ms) * 100, `sleeping ${ms} ms`);
      await wait(Math.min(tick, ms - (Date.now() - start)), app.signal);
    }
    app.progress(100);
    for (const c of chunks) await app.emit(c);
    app.end();
  });
}
