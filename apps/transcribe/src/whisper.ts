import {
  env,
  pipeline,
  WhisperTextStreamer,
  type AutomaticSpeechRecognitionPipeline,
  type WhisperTokenizer,
} from '@huggingface/transformers';
import type { AsrOutput } from './segments.ts';

export const MODEL = 'onnx-community/whisper-base.en_timestamped';
/** Must match the revision pinned in pipe.json (scripts/pin-assets.ts). */
export const REVISION = 'fa239a41836c3305f6beec180e5940f3823ff5b8';
export const ORT_WASM = 'ort-wasm-simd-threaded.asyncify.wasm';
export const CHUNK_SEC = 30;
export const STRIDE_SEC = 5;

export type Device = 'webgpu' | 'cpu';

/**
 * Weights per device. On WebGPU: an fp32 encoder (the encoder is most of the
 * compute and is sensitive to quantisation) and a 4-bit decoder (small, fast
 * to stream through the GPU, and needs no shader-f16). On the CPU: 8-bit
 * both, which ONNX Runtime's WASM kernels handle well.
 */
export const VARIANTS = {
  webgpu: { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } },
  cpu: { device: 'wasm', dtype: 'q8' },
} as const;

/** Fetches an asset by its path in the model repo; undefined if the manifest doesn't list it. */
export type AssetLookup = (path: string) => Promise<Blob | undefined>;

/**
 * Serves model files to transformers.js from kernel-provided assets, keyed
 * by their path in the model repo (`onnx/encoder_model.onnx`). transformers.js
 * checks its cache before it would ever fetch, so with every file it needs
 * listed it never touches the network (which the sandbox blocks anyway).
 * Weights are `request` assets, so asking for one here is what downloads it.
 */
export function assetCache(lookup: AssetLookup) {
  const path = (request: RequestInfo | URL): string => {
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    return url.match(/\/resolve\/[^/]+\/(.+)$/)?.[1] ?? url.replace(/^.*?\/whisper[^/]*\//, '');
  };
  return {
    async match(request: RequestInfo | URL): Promise<Response | undefined> {
      const blob = await lookup(path(request));
      return blob && new Response(blob, { headers: { 'content-length': String(blob.size) } });
    },
    async put(): Promise<void> {
      // Nothing to do: the kernel owns caching.
    },
  };
}

/** WebGPU is usable if the browser hands out an adapter (it may expose navigator.gpu and still have none). */
export async function hasWebGpu(): Promise<boolean> {
  const gpu = (globalThis.navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  try {
    return (await gpu.requestAdapter()) !== null;
  } catch {
    return false;
  }
}

let configured = false;

async function configure(lookup: AssetLookup): Promise<void> {
  if (configured) return;
  const wasm = await lookup(ORT_WASM);
  if (!wasm) throw new Error(`missing asset ${ORT_WASM}`);
  env.allowLocalModels = false;
  env.useBrowserCache = false;
  env.useCustomCache = true;
  env.customCache = assetCache(lookup);
  // Hand ONNX Runtime its WASM binary directly instead of letting it fetch
  // one. The WebGPU backend runs inside the same WASM runtime.
  env.useWasmCache = false;
  const onnx = env.backends.onnx as { wasm?: { wasmBinary?: ArrayBuffer; wasmPaths?: unknown; numThreads?: number; proxy?: boolean } };
  if (onnx.wasm) {
    onnx.wasm.wasmBinary = await wasm.arrayBuffer();
    // transformers.js points wasmPaths at a CDN; the bundled ONNX Runtime
    // build already embeds its JS glue, so clear it and nothing is fetched.
    onnx.wasm.wasmPaths = undefined;
    // Threads need cross-origin isolation and nested workers; the sandbox has neither.
    onnx.wasm.numThreads = 1;
    onnx.wasm.proxy = false;
  }
  configured = true;
}

export async function loadTranscriber(lookup: AssetLookup, device: Device): Promise<AutomaticSpeechRecognitionPipeline> {
  await configure(lookup);
  const variant = VARIANTS[device];
  return (await pipeline('automatic-speech-recognition', MODEL, {
    revision: REVISION,
    device: variant.device,
    dtype: variant.dtype,
  })) as AutomaticSpeechRecognitionPipeline;
}

/**
 * Transcribe 16 kHz mono audio in overlapping 30 s windows. `onWindow` fires
 * after each window; `onToken` fires on every generated token (a heartbeat
 * for the kernel's idle timer).
 */
export async function transcribe(
  asr: AutomaticSpeechRecognitionPipeline,
  audio: Float32Array,
  hooks: { onWindow?: () => void; onToken?: () => void } = {},
): Promise<AsrOutput> {
  const streamer = new WhisperTextStreamer(asr.tokenizer as WhisperTokenizer, {
    skip_prompt: true,
    token_callback_function: () => hooks.onToken?.(),
    on_finalize: () => hooks.onWindow?.(),
  });
  return (await asr(audio, {
    chunk_length_s: CHUNK_SEC,
    stride_length_s: STRIDE_SEC,
    return_timestamps: 'word',
    streamer,
  })) as AsrOutput;
}
