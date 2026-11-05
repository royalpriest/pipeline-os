import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ManifestSchema, defaultCatalogue, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { downmix, Resampler } from './resample.ts';
import { countWindows, toTranscript } from './segments.ts';
import { assetCache, CHUNK_SEC, MODELS, ORT_WASM, pickModel, STRIDE_SEC, VARIANTS } from './whisper.ts';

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
  const w = (start: number | null, end: number | null, text: string) => ({ timestamp: [start, end] as [number | null, number | null], text });
  const words = (t: ReturnType<typeof toTranscript>) => t.segments.map((s) => s.words?.map((x) => x.text).join(' '));

  it('keeps each word with its own time and groups words into sentences', () => {
    const t = toTranscript(
      {
        text: '...',
        chunks: [
          w(0.52, 0.76, ' And'),
          w(0.76, 1.14, ' so'),
          w(1.14, 3.52, ' Americans,'),
          w(3.52, 4.2, ' ask'),
          w(4.2, 5.48, ' not.'),
          w(5.6, 6, ' Ask'),
          w(6, null, ' what'),
          w(6.5, 7, ' you'),
        ],
      },
      7.5,
      'en',
    );
    expect(t).toEqual({
      language: 'en',
      segments: [
        {
          start: 0.52,
          end: 5.48,
          text: 'And so Americans, ask not.',
          words: [
            { start: 0.52, end: 0.76, text: 'And' },
            { start: 0.76, end: 1.14, text: 'so' },
            { start: 1.14, end: 3.52, text: 'Americans,' },
            { start: 3.52, end: 4.2, text: 'ask' },
            { start: 4.2, end: 5.48, text: 'not.' },
          ],
        },
        {
          start: 5.6,
          end: 7,
          text: 'Ask what you',
          words: [
            { start: 5.6, end: 6, text: 'Ask' },
            // A missing end becomes the next word's start.
            { start: 6, end: 6.5, text: 'what' },
            { start: 6.5, end: 7, text: 'you' },
          ],
        },
      ],
    });
    expect(defaultCatalogue.checkChunk('Transcript', t)).toEqual({ ok: true });
  });

  it('drops non-speech tags, even when Whisper splits them over several words', () => {
    const t = toTranscript(
      { text: '...', chunks: [w(0, 1, ' [BLANK_AUDIO]'), w(1, 2, ' Hello'), w(2, 2.5, ' (upbeat'), w(2.5, 3, ' music)'), w(3, 4, ' there.'), w(4, 5, '  ')] },
      5,
    );
    // The music filled 2–3 s, a real pause, so the words land in two segments.
    expect(words(t)).toEqual(['Hello', 'there.']);
  });

  it('breaks at a pause, and splits long run-on speech at the last comma', () => {
    const pause = toTranscript({ text: '', chunks: [w(0, 1, ' one'), w(2.5, 3, ' two')] }, 3);
    expect(words(pause)).toEqual(['one', 'two']);

    // 20 words, 1 s each, no full stop: a comma after word 8 is where it splits.
    const runOn = Array.from({ length: 20 }, (_, i) => w(i, i + 1, i === 7 ? ' w7,' : ` w${i}`));
    const t = toTranscript({ text: '', chunks: runOn }, 20);
    expect(t.segments.map((s) => [s.start, s.end])).toEqual([
      [0, 8],
      [8, 20],
    ]);
    // With no comma at all, it splits hard at 12 s.
    const flat = toTranscript({ text: '', chunks: Array.from({ length: 20 }, (_, i) => w(i, i + 1, ` w${i}`)) }, 20);
    expect(flat.segments.map((s) => [s.start, s.end])).toEqual([
      [0, 12],
      [12, 20],
    ]);
  });

  it("drops Whisper's hallucinations: text squeezed into no time at a window boundary or in silence", () => {
    const loop = (text: string) => text.split(' ').map((t) => w(29.98, 29.98, ` ${t}`));
    const t = toTranscript(
      {
        text: '',
        chunks: [
          w(20, 20.5, ' This'),
          w(20.5, 21, ' is'),
          w(21, 22, ' real.'),
          ...loop("I'm just going to do it."),
          ...loop("I'm just going to do it."),
          ...loop('Thanks for watching guys!'),
          // Fast but human: 4 words in 0.3 s (13 a second) stays.
          w(30, 30.05, ' Can'),
          w(30.05, 30.1, ' we'),
          w(30.1, 30.2, ' open'),
          w(30.2, 30.3, ' one?'),
          // A lone word with a squashed time is harmless and stays.
          w(31, 31, ' Great.'),
        ],
      },
      40,
    );
    expect(t.segments.map((x) => x.text)).toEqual(['This is real.', 'Can we open one?', 'Great.']);
  });

  it('clamps times into the audio, keeps them in order, and handles text-only output', () => {
    expect(toTranscript({ text: 'hi', chunks: [w(-1, 99, 'hi')] }, 5).segments).toEqual([
      { start: 0, end: 5, text: 'hi', words: [{ start: 0, end: 5, text: 'hi' }] },
    ]);
    const backwards = toTranscript({ text: '', chunks: [w(2, 3, ' a'), w(1, null, ' b')] }, 4);
    expect(backwards.segments[0]?.words).toEqual([
      { start: 2, end: 3, text: 'a' },
      { start: 2, end: 4, text: 'b' },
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

describe('asset cache', () => {
  const assets = {
    'base/config.json': new Blob(['{"a":1}']),
    'tiny/config.json': new Blob(['{"a":2}']),
    'base/onnx/encoder_model_quantized.onnx': new Blob([new Uint8Array(3)]),
  };
  const asked: string[] = [];
  const cache = assetCache(async (name) => {
    asked.push(name);
    return assets[name as keyof typeof assets];
  });
  const url = (size: keyof typeof MODELS, file: string, rev: string = MODELS[size].revision) =>
    `https://huggingface.co/${MODELS[size].id}/resolve/${rev}/${file}`;

  it("serves each model's files under its size, by path in the model repo", async () => {
    expect(await (await cache.match(url('base', 'config.json')))?.json()).toEqual({ a: 1 });
    expect(await (await cache.match(url('tiny', 'config.json')))?.json()).toEqual({ a: 2 });
    const onnx = await cache.match(new Request(url('base', 'onnx/encoder_model_quantized.onnx', 'main')));
    expect(onnx?.headers.get('content-length')).toBe('3');
  });

  it('misses (rather than inventing) files it does not have, and models it does not know', async () => {
    expect(await cache.match(url('base', 'tokenizer.json'))).toBeUndefined();
    expect(await cache.match('https://huggingface.co/onnx-community/whisper-small.en/resolve/main/config.json')).toBeUndefined();
  });

  it('asks the lookup for <size>/<path>', () => {
    expect(asked).toContain('base/onnx/encoder_model_quantized.onnx');
    expect(asked).toContain('tiny/config.json');
    expect(asked).toContain('base/tokenizer.json');
  });
});

describe('--model', () => {
  it('uses the size asked for', () => {
    expect(pickModel('base', 2)).toBe('base');
    expect(pickModel('tiny', 16)).toBe('tiny');
  });

  it('auto: tiny at 4 GB or less, base above that or when the browser does not say', () => {
    expect(pickModel('auto', 2)).toBe('tiny');
    expect(pickModel('auto', 4)).toBe('tiny');
    expect(pickModel('auto', 8)).toBe('base');
    expect(pickModel('auto', undefined)).toBe('base');
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Video → Transcript, no network, --model base|tiny|auto, --device auto|webgpu|cpu', () => {
    const r = validate(ManifestSchema, manifest);
    expect(r.ok).toBe(true);
    expect(manifest.options.model).toMatchObject({ values: ['base', 'tiny', 'auto'], default: 'base' });
    expect(manifest.options.device).toMatchObject({ values: ['auto', 'webgpu', 'cpu'], default: 'auto' });
    expect(manifest).toMatchObject({ input: 'Video', output: 'Transcript', permissions: { network: false } });
  });

  it('sends only the ONNX Runtime with init; every model file is on request, for both sizes and devices', () => {
    const assets = manifest.assets as Record<string, { load?: string; url: string; bytes: number }>;
    expect(Object.keys(assets).filter((n) => assets[n]?.load !== 'request')).toEqual([ORT_WASM]);
    const files = [
      // CPU: 8-bit; WebGPU: fp32 encoder, 4-bit decoder (the dtypes whisper.ts asks for).
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
      'onnx/encoder_model.onnx',
      'onnx/decoder_model_merged_q4.onnx',
      'config.json',
      'tokenizer.json',
    ];
    for (const size of Object.keys(MODELS)) for (const f of files) expect(assets[`${size}/${f}`], `${size}/${f}`).toBeDefined();
    expect(VARIANTS.cpu.dtype).toBe('q8');
    expect(VARIANTS.webgpu.dtype).toEqual({ encoder_model: 'fp32', decoder_model_merged: 'q4' });
  });

  it('pins every model file at the revision whisper.ts loads', () => {
    const remote = Object.entries(manifest.assets).filter(([name]) => name !== ORT_WASM);
    expect(remote.length).toBe(18);
    for (const [name, a] of remote) {
      const [size, ...path] = name.split('/');
      const model = MODELS[size as keyof typeof MODELS];
      expect(a.url).toBe(`https://huggingface.co/${model.id}/resolve/${model.revision}/${path.join('/')}`);
    }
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
