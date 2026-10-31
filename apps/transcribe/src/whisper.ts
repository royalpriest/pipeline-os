import {
  env,
  pipeline,
  WhisperTextStreamer,
  type AutomaticSpeechRecognitionPipeline,
  type WhisperTokenizer,
} from '@huggingface/transformers';
import type { AsrOutput } from './segments.ts';

export const MODEL = 'onnx-community/whisper-base.en';
/** Must match the revision pinned in pipe.json (scripts/pin-assets.ts). */
export const REVISION = '51eefc0af78b103839eda9e7e4f4186acc6517fe';
export const ORT_WASM = 'ort-wasm-simd-threaded.asyncify.wasm';
export const CHUNK_SEC = 30;
export const STRIDE_SEC = 5;

/**
 * Serves model files to transformers.js from the Blobs the kernel handed us,
 * keyed by their path in the model repo (`onnx/encoder_model_quantized.onnx`).
 * transformers.js checks its cache before it would ever fetch, so with every
 * file present it never touches the network (which the sandbox blocks anyway).
 */
export function assetCache(assets: Readonly<Record<string, Blob>>) {
  const lookup = (request: RequestInfo | URL): Blob | undefined => {
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    const path = url.match(/\/resolve\/[^/]+\/(.+)$/)?.[1] ?? url.replace(/^.*?\/whisper[^/]*\//, '');
    return assets[path];
  };
  return {
    async match(request: RequestInfo | URL): Promise<Response | undefined> {
      const blob = lookup(request);
      return blob && new Response(blob, { headers: { 'content-length': String(blob.size) } });
    },
    async put(): Promise<void> {
      // Nothing to do: the kernel owns caching.
    },
  };
}

export async function loadTranscriber(assets: Readonly<Record<string, Blob>>): Promise<AutomaticSpeechRecognitionPipeline> {
  const wasm = assets[ORT_WASM];
  if (!wasm) throw new Error(`missing asset ${ORT_WASM}`);

  env.allowLocalModels = false;
  env.useBrowserCache = false;
  env.useCustomCache = true;
  env.customCache = assetCache(assets);
  // Hand ONNX Runtime its WASM binary directly instead of letting it fetch one.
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

  return (await pipeline('automatic-speech-recognition', MODEL, {
    dtype: 'q8',
    device: 'wasm',
    revision: REVISION,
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
    return_timestamps: true,
    streamer,
  })) as AsrOutput;
}
