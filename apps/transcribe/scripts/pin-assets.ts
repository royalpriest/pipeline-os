// Writes the `assets` block of pipe.json: the files of each Whisper size
// from Hugging Face at a pinned commit (named `<size>/<path>`), and the ONNX Runtime WASM binary that matches the
// installed onnxruntime-web (served by the shell under /vendor/). Rerun
// after changing the model, the revision or the transformers.js version.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { MODELS } from '../src/models.ts';

// Every model file is `request`: the app asks for the size it runs (--model)
// and the weights that fit the device, so a run downloads only those. Only
// the ONNX Runtime WASM, which every run needs, arrives with `init`.
const MODEL_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  // CPU (WASM): 8-bit weights.
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
  // WebGPU: fp32 encoder, 4-bit decoder. Needs no shader-f16, so it runs on any adapter.
  'onnx/encoder_model.onnx',
  'onnx/decoder_model_merged_q4.onnx',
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
for (const [size, model] of Object.entries(MODELS)) {
  for (const file of MODEL_FILES) {
    const url = `https://huggingface.co/${model.id}/resolve/${model.revision}/${file}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const body = new Uint8Array(await res.arrayBuffer());
    assets[`${size}/${file}`] = { url, sha256: sha256(body), bytes: body.byteLength, load: 'request' };
    console.log(`${size}/${file}: ${(body.byteLength / 1e6).toFixed(1)} MB`);
  }
}

const path = new URL('../pipe.json', import.meta.url);
const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
writeFileSync(path, JSON.stringify({ ...manifest, assets }, null, 2) + '\n');
console.log(`pinned ${Object.keys(assets).length} assets (onnxruntime-web ${ortVersion})`);
