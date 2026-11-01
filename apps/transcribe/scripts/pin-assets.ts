// Writes the `assets` block of pipe.json: the Whisper files from Hugging
// Face at a pinned commit, and the ONNX Runtime WASM binary that matches the
// installed onnxruntime-web (served by the shell under /vendor/). Rerun
// after changing the model, the revision or the transformers.js version.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export const MODEL = 'onnx-community/whisper-base.en_timestamped';
export const REVISION = 'fa239a41836c3305f6beec180e5940f3823ff5b8';
// Small files every run needs arrive with `init`. Weights are `request`:
// the app asks for the set that fits the device, so a laptop with a GPU
// never downloads the CPU weights, and the other way round.
const MODEL_FILES: [string, 'init' | 'request'][] = [
  ['config.json', 'init'],
  ['generation_config.json', 'init'],
  ['preprocessor_config.json', 'init'],
  ['tokenizer.json', 'init'],
  ['tokenizer_config.json', 'init'],
  // CPU (WASM): 8-bit weights.
  ['onnx/encoder_model_quantized.onnx', 'request'],
  ['onnx/decoder_model_merged_quantized.onnx', 'request'],
  // WebGPU: fp32 encoder, 4-bit decoder. Needs no shader-f16, so it runs on any adapter.
  ['onnx/encoder_model.onnx', 'request'],
  ['onnx/decoder_model_merged_q4.onnx', 'request'],
];
export const ORT_WASM = 'ort-wasm-simd-threaded.asyncify.wasm';

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// onnxruntime-web is a dependency of transformers.js, so resolve it from there.
const require = createRequire(createRequire(import.meta.url).resolve('@huggingface/transformers'));
const ortDist = dirname(require.resolve('onnxruntime-web'));
const ortVersion = (JSON.parse(readFileSync(join(ortDist, '../package.json'), 'utf8')) as { version: string }).version;
const wasm = readFileSync(join(ortDist, ORT_WASM));

const assets: Record<string, { url: string; sha256: string; bytes: number; load?: 'request' }> = {
  [ORT_WASM]: { url: `/vendor/onnxruntime-web@${ortVersion}/${ORT_WASM}`, sha256: sha256(wasm), bytes: wasm.byteLength },
};
for (const [file, load] of MODEL_FILES) {
  const url = `https://huggingface.co/${MODEL}/resolve/${REVISION}/${file}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const body = new Uint8Array(await res.arrayBuffer());
  assets[file] = { url, sha256: sha256(body), bytes: body.byteLength, ...(load === 'request' && { load }) };
  console.log(`${file}: ${(body.byteLength / 1e6).toFixed(1)} MB`);
}

const path = new URL('../pipe.json', import.meta.url);
const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
writeFileSync(path, JSON.stringify({ ...manifest, assets }, null, 2) + '\n');
console.log(`pinned ${Object.keys(assets).length} assets (onnxruntime-web ${ortVersion})`);
