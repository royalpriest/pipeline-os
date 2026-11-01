import type { AppSource } from '@pipeline-os/kernel';
import upper from '@pipeline-os/app-upper/pipe.json';
import wordcount from '@pipeline-os/app-wordcount/pipe.json';
import sleep from '@pipeline-os/app-sleep/pipe.json';
import transcribe from '@pipeline-os/app-transcribe/pipe.json';
import highlights from '@pipeline-os/app-highlights/pipe.json';
import cutShorts from '@pipeline-os/app-cut-shorts/pipe.json';
import caption from '@pipeline-os/app-caption/pipe.json';
import exportApp from '@pipeline-os/app-export/pipe.json';
// `?worker&url` makes Vite bundle each app as its own worker module and
// give us its URL; the sandbox bootstrap imports it after lockdown.
import upperUrl from '../../../apps/upper/src/index.ts?worker&url';
import wordcountUrl from '../../../apps/wordcount/src/index.ts?worker&url';
import sleepUrl from '../../../apps/sleep/src/index.ts?worker&url';
import transcribeUrl from '../../../apps/transcribe/src/index.ts?worker&url';
import highlightsUrl from '../../../apps/highlights/src/index.ts?worker&url';
import cutShortsUrl from '../../../apps/cut-shorts/src/index.ts?worker&url';
import captionUrl from '../../../apps/caption/src/index.ts?worker&url';
import exportUrl from '../../../apps/export/src/index.ts?worker&url';

/** First-party apps. Later: a manifest URL per app, loaded at runtime. */
export const builtinApps: { manifest: unknown; source: AppSource }[] = [
  { manifest: upper, source: { kind: 'url', url: upperUrl } },
  { manifest: wordcount, source: { kind: 'url', url: wordcountUrl } },
  { manifest: sleep, source: { kind: 'url', url: sleepUrl } },
  { manifest: transcribe, source: { kind: 'url', url: transcribeUrl } },
  { manifest: highlights, source: { kind: 'url', url: highlightsUrl } },
  { manifest: cutShorts, source: { kind: 'url', url: cutShortsUrl } },
  { manifest: caption, source: { kind: 'url', url: captionUrl } },
  { manifest: exportApp, source: { kind: 'url', url: exportUrl } },
];
