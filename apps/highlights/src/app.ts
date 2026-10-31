import { connect, type Endpoint } from '@pipeline-os/app-sdk';
import { pickHighlights, type Highlight, type Segment } from './score.ts';

interface Transcript {
  language?: string;
  segments: Segment[];
}

/** Transcript → Highlight[], best first. */
export function highlights(endpoint?: Endpoint): void {
  const app = connect<Transcript, Highlight[]>(endpoint);
  const segments: Segment[] = [];
  app.onInput((t) => void segments.push(...t.segments));
  app.onEnd(() => {
    const opts = { top: Number(app.options.top ?? 5), min: Number(app.options.min ?? 15), max: Number(app.options.max ?? 60) };
    app.progress(50, `scoring ${segments.length} segments`);
    app.end(pickHighlights(segments, opts));
  });
}
