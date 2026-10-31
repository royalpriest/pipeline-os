import { connect, type Endpoint } from '@pipeline-os/app-sdk';
import { AudioExtractor } from './audio.ts';
import { WHISPER_RATE } from './resample.ts';
import { countWindows, toTranscript, type Transcript } from './segments.ts';
import { CHUNK_SEC, STRIDE_SEC, loadTranscriber, transcribe as run } from './whisper.ts';

/**
 * Video → Transcript. Progress: 0–10 % reading the video, 10–15 % loading
 * the model, 15–100 % transcribing (one step per 30 s window).
 */
export function transcribe(endpoint?: Endpoint): void {
  const app = connect<Uint8Array, Transcript>(endpoint);
  const audio = new AudioExtractor();
  let received = 0;
  let lastBeat = 0;

  // Start loading the model while the video streams in.
  let model: ReturnType<typeof loadTranscriber> | undefined;
  app.onInit(() => {
    model = loadTranscriber(app.assets);
    model.catch(() => undefined); // surfaced in onEnd
  });

  app.onInput((chunk) => {
    audio.push(chunk);
    received += chunk.byteLength;
    const now = Date.now();
    if (now - lastBeat > 500) {
      lastBeat = now;
      app.progress(Math.min(9, received / 1e8), `reading video (${(received / 1e6).toFixed(0)} MB)`);
    }
  });

  app.onEnd(async () => {
    app.progress(10, 'decoding audio');
    const { samples, durationSec } = await audio.finish();
    if (!samples.length) return app.end({ segments: [] });

    app.progress(10, 'loading Whisper');
    const asr = await (model as ReturnType<typeof loadTranscriber>);

    const windows = countWindows(samples.length, WHISPER_RATE, CHUNK_SEC, STRIDE_SEC);
    let done = 0;
    const report = () => app.progress(15 + (85 * done) / windows, `transcribing ${fmt(durationSec)}: window ${Math.min(done + 1, windows)} of ${windows}`);
    report();
    const out = await run(asr, samples, {
      onWindow: () => {
        done++;
        report();
      },
      onToken: () => {
        const now = Date.now();
        if (now - lastBeat > 2000) {
          lastBeat = now;
          report();
        }
      },
    });
    app.end(toTranscript(out, durationSec, 'en'));
  });
}

function fmt(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`;
}
