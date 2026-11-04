import { connect, type App, type Endpoint } from '@pipeline-os/app-sdk';
import manifest from '../pipe.json' with { type: 'json' };
import { extractAudio } from './audio.ts';
import { WHISPER_RATE } from './resample.ts';
import { countWindows, toTranscript, type Transcript } from './segments.ts';
import { CHUNK_SEC, STRIDE_SEC, hasWebGpu, loadTranscriber, pickModel, transcribe as run, type Device, type ModelSize } from './whisper.ts';

type Loaded = { asr: Awaited<ReturnType<typeof loadTranscriber>>; size: ModelSize; device: Device };

/**
 * `--model` picks the Whisper size (see pickModel for auto).
 * `--device auto` (default): WebGPU when the browser hands out an adapter,
 * falling back to the CPU if the GPU path fails to load. `webgpu` and `cpu`
 * force one or the other (and fail rather than fall back).
 */
async function loadModel(app: App<Blob | Uint8Array, Transcript>): Promise<Loaded> {
  // Only names the manifest lists; anything else is a miss, not a request.
  const known = new Set(Object.keys(manifest.assets));
  const lookup = (path: string) => (known.has(path) ? app.asset(path) : Promise.resolve(undefined));
  const want = String(app.options.device ?? 'auto');
  const memory = (globalThis.navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const size = pickModel(String(app.options.model ?? 'base'), memory);

  if (want !== 'cpu') {
    const gpu = await hasWebGpu();
    if (!gpu && want === 'webgpu') throw new Error('--device webgpu: this browser has no WebGPU adapter');
    if (gpu) {
      try {
        return { asr: await loadTranscriber(lookup, size, 'webgpu'), size, device: 'webgpu' };
      } catch (err) {
        if (want === 'webgpu') throw err;
        app.progress(10, `WebGPU failed (${err instanceof Error ? err.message : String(err)}); using the CPU`);
      }
    }
  }
  return { asr: await loadTranscriber(lookup, size, 'cpu'), size, device: 'cpu' };
}

/**
 * Video → Transcript. Progress: 0–10 % decoding the audio, 10–15 % loading
 * the model, 15–100 % transcribing (one step per 30 s window).
 *
 * A stored video arrives as one Blob and is read with random access; video
 * streamed as byte chunks from an upstream app is gathered into a Blob first.
 */
export function transcribe(endpoint?: Endpoint): void {
  const app = connect<Blob | Uint8Array, Transcript>(endpoint);
  const parts: (Blob | Uint8Array<ArrayBuffer>)[] = [];
  let lastBeat = 0;

  // Start loading the model (and downloading its weights) while the video streams in.
  let model: Promise<Loaded> | undefined;
  app.onInit(() => {
    model = loadModel(app);
    model.catch(() => undefined); // surfaced in onEnd
  });

  app.onInput((chunk) => void parts.push(chunk as Blob | Uint8Array<ArrayBuffer>));

  app.onEnd(async () => {
    const file = parts.length === 1 && parts[0] instanceof Blob ? parts[0] : new Blob(parts);
    app.progress(0, 'decoding audio');
    const { samples, durationSec } = await extractAudio(file, (f) => {
      const now = Date.now();
      if (now - lastBeat > 500) {
        lastBeat = now;
        app.progress(10 * f, `decoding audio (${Math.round(100 * f)}%)`);
      }
    });
    if (!samples.length) return app.end({ segments: [] });

    app.progress(10, 'loading Whisper');
    const { asr, size, device } = await (model as Promise<Loaded>);
    const on = `${device === 'webgpu' ? 'WebGPU' : 'CPU'}, Whisper ${size}.en`;

    const windows = countWindows(samples.length, WHISPER_RATE, CHUNK_SEC, STRIDE_SEC);
    let done = 0;
    const report = () =>
      app.progress(15 + (85 * done) / windows, `transcribing ${fmt(durationSec)} on ${on}: window ${Math.min(done + 1, windows)} of ${windows}`);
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
