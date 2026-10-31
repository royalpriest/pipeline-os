import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ManifestSchema, defaultCatalogue, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { webCodecsCodec } from './audio.ts';
import { downmix, Resampler } from './resample.ts';
import { countWindows, toTranscript } from './segments.ts';
import { assetCache, CHUNK_SEC, MODEL, ORT_WASM, REVISION, STRIDE_SEC } from './whisper.ts';

describe('resampling', () => {
  it('downmixes channels by averaging', () => {
    expect([...downmix([new Float32Array([1, 0.5]), new Float32Array([0, -0.5])])]).toEqual([0.5, 0]);
    expect(downmix([])).toHaveLength(0);
  });

  it('turns 48 kHz into 16 kHz by averaging each group of 3 samples', () => {
    const r = new Resampler(48_000);
    r.push(new Float32Array([3, 3, 3, 6, 6, 6]));
    expect([...r.finish()]).toEqual([3, 6]);
  });

  it('keeps fractional ratios exact across push() boundaries', () => {
    // 44.1 kHz → 16 kHz: 1 s of audio in uneven blocks must give 16000 samples.
    const r = new Resampler(44_100);
    const block = new Float32Array(1000).fill(0.25);
    for (let left = 44_100; left > 0; left -= 1000) r.push(block.subarray(0, Math.min(1000, left)));
    const out = r.finish();
    expect(out.length).toBe(16_000);
    expect(Math.max(...out.map((x) => Math.abs(x - 0.25)))).toBeLessThan(1e-6);
  });

  it('removes a tone above the new Nyquist rate (anti-aliasing)', () => {
    // 24 kHz alternating signal at 48 kHz: should average out to ~0 at 16 kHz.
    const r = new Resampler(48_000);
    r.push(Float32Array.from({ length: 4800 }, (_, i) => (i % 2 ? 1 : -1)));
    const out = r.finish();
    expect(Math.max(...out.map(Math.abs))).toBeLessThanOrEqual(1 / 3 + 1e-6);
  });

  it('rejects nonsense rates', () => {
    expect(() => new Resampler(0)).toThrow(/invalid sample rates/);
  });
});

describe('transcript assembly', () => {
  it('maps Whisper chunks to segments, filling missing ends and dropping non-speech', () => {
    const t = toTranscript(
      {
        text: '...',
        chunks: [
          { timestamp: [0, 4.2], text: ' And so my fellow Americans,' },
          { timestamp: [4.2, 6], text: ' [BLANK_AUDIO]' },
          { timestamp: [6, null], text: ' ask not' },
          { timestamp: [9.5, null], text: ' what your country can do ' },
          { timestamp: [10, 11], text: '   ' },
        ],
      },
      11.02,
      'en',
    );
    expect(t).toEqual({
      language: 'en',
      segments: [
        { start: 0, end: 4.2, text: 'And so my fellow Americans,' },
        { start: 6, end: 9.5, text: 'ask not' },
        { start: 9.5, end: 10, text: 'what your country can do' },
      ],
    });
    expect(defaultCatalogue.checkChunk('Transcript', t)).toEqual({ ok: true });
  });

  it('clamps times into the audio and handles text-only output', () => {
    expect(toTranscript({ text: 'hi', chunks: [{ timestamp: [-1, 99], text: 'hi' }] }, 5).segments).toEqual([
      { start: 0, end: 5, text: 'hi' },
    ]);
    expect(toTranscript({ text: ' hello ' }, 3).segments).toEqual([{ start: 0, end: 3, text: 'hello' }]);
    expect(toTranscript({ text: '' }, 3).segments).toEqual([]);
  });

  it('counts windows the way transformers.js chunks audio', () => {
    const rate = 16_000;
    expect(countWindows(rate * 11, rate, CHUNK_SEC, STRIDE_SEC)).toBe(1);
    expect(countWindows(rate * 30, rate, CHUNK_SEC, STRIDE_SEC)).toBe(1);
    expect(countWindows(rate * 31, rate, CHUNK_SEC, STRIDE_SEC)).toBe(2);
    // The 88 s test clip ran 4 windows in the browser.
    expect(countWindows(rate * 88, rate, CHUNK_SEC, STRIDE_SEC)).toBe(4);
    expect(countWindows(rate * 1800, rate, CHUNK_SEC, STRIDE_SEC)).toBe(90);
  });
});

describe('codecs', () => {
  it('maps mp4 codec strings to WebCodecs', () => {
    expect(webCodecsCodec('mp4a.40.2')).toBe('mp4a.40.2');
    expect(webCodecsCodec('Opus')).toBe('opus');
    expect(webCodecsCodec('mp4a.6b')).toBe('mp3');
    expect(webCodecsCodec('ac-3')).toBeUndefined();
  });
});

describe('asset cache', () => {
  const assets = { 'config.json': new Blob(['{"a":1}']), 'onnx/encoder_model_quantized.onnx': new Blob([new Uint8Array(3)]) };
  const cache = assetCache(assets);

  it('serves files by their path in the model repo', async () => {
    const res = await cache.match(`https://huggingface.co/${MODEL}/resolve/${REVISION}/config.json`);
    expect(await res?.json()).toEqual({ a: 1 });
    const onnx = await cache.match(new Request(`https://huggingface.co/${MODEL}/resolve/main/onnx/encoder_model_quantized.onnx`));
    expect(onnx?.headers.get('content-length')).toBe('3');
  });

  it('misses (rather than inventing) files it does not have', async () => {
    expect(await cache.match(`https://huggingface.co/${MODEL}/resolve/main/tokenizer.json`)).toBeUndefined();
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Video → Transcript, no network', () => {
    const r = validate(ManifestSchema, manifest);
    expect(r.ok).toBe(true);
    expect(manifest).toMatchObject({ input: 'Video', output: 'Transcript', permissions: { network: false } });
  });

  it('pins every model file at the revision whisper.ts loads', () => {
    const remote = Object.entries(manifest.assets).filter(([name]) => name !== ORT_WASM);
    expect(remote.length).toBeGreaterThan(0);
    for (const [name, a] of remote) expect(a.url).toBe(`https://huggingface.co/${MODEL}/resolve/${REVISION}/${name}`);
  });

  it('pins the ONNX Runtime WASM that matches the installed onnxruntime-web (run `pnpm --filter @pipeline-os/app-transcribe assets` after upgrading)', () => {
    const require = createRequire(createRequire(import.meta.url).resolve('@huggingface/transformers'));
    const dist = dirname(require.resolve('onnxruntime-web'));
    const version = (JSON.parse(readFileSync(join(dist, '../package.json'), 'utf8')) as { version: string }).version;
    const wasm = manifest.assets[ORT_WASM];
    expect(wasm.url).toBe(`/vendor/onnxruntime-web@${version}/${ORT_WASM}`);
    expect(wasm.bytes).toBe(readFileSync(join(dist, ORT_WASM)).byteLength);
  });
});
