# Whisper memory on the CPU path

**Question (Phase 1 task):** transcribe peaks at about 1 GB of browser memory. Can weight copies be avoided?

**Answer:** not in any way we control. The memory sits inside ONNX Runtime's WebAssembly heap, which grows while the model loads and never shrinks. What's left are trade-offs (below). The memory is per run: transcribe runs in its own worker, which is terminated when the step ends, so it all goes back afterwards.

## How it was measured

A throwaway probe worker loaded Whisper exactly as `apps/transcribe` does (same transformers.js and ONNX Runtime versions, WASM, one thread, q8 weights, same `assetCache`) and transcribed 88 s of audio in 30 s windows. At each stage it reported the size of ONNX Runtime's `WebAssembly.Memory`, and the driver sampled the resident memory of all Chromium processes (`ps`), minus the page's baseline. Headless Chromium on Linux, November 2026. Single runs vary by about ±50 MB.

## Results

| Variant | WASM heap after load | WASM heap after transcribing | Peak growth (all processes) | Time to transcribe 88 s |
|---|---|---|---|---|
| base.en q8 (today) | 282 MB | 406 MB | ~790 MB | 13.4 s |
| base.en, `graphOptimizationLevel: 'disabled'` | 204 MB | 303 MB | ~683 MB | 15.4 s |
| base.en, `graphOptimizationLevel: 'basic'` | | | ~802 MB | 14.4 s |
| base.en, `enableCpuMemArena: false` and/or `enableMemPattern: false` | | | 796–820 MB (no change) | |
| tiny.en q8 | 176 MB | 253 MB | ~556 MB | 6.4 s |
| tiny.en q8, optimisation disabled | 122 MB | 199 MB | ~542 MB | 6.6 s |

What this shows:

- **77 MB of weights become a 282 MB heap.** ONNX Runtime copies the model into its heap, parses it, builds initialisers and optimises the graph. The copies are freed inside the heap, but WebAssembly memory can't be handed back, so the high-water mark stays.
- **Inference adds another 100–125 MB** of working memory (activations, the decoder's cache) on top.
- **The JavaScript-side copies are not the problem.** Reading each weight file into an ArrayBuffer for ONNX Runtime is short-lived and collectable. The rest of the process growth outside the heap is compiled WASM code, transformers.js and the tokenizer.
- **ONNX Runtime's arena and memory-pattern switches change nothing measurable.**

## Options

1. **Keep it as it is.** About 800 MB at peak, only while transcribing, and freed afterwards. Fine on most laptops with 8 GB or more.
2. **Turn graph optimisation off:** about 16 % less memory (−110 to −130 MB) for about 15 % slower transcription. A small win for a real cost; not recommended on its own.
3. **Offer `--model tiny`** (on-request assets, so its 41 MB only downloads if chosen): about 30 % less memory and twice as fast, but noticeably less accurate than base.en. That matters, because highlights and captions are only as good as the transcript.
4. **Pick tiny automatically on low-memory devices**, using `navigator.deviceMemory` (≤ 4 GB). Same trade-off, applied only where memory is tight.
5. **WebGPU** keeps the weights in GPU memory rather than the WASM heap, so this mostly affects the CPU fallback. Measuring it needs a real GPU (an open Phase 1 task).

## Decision

Options 3 and 4 are in (transcribe 1.2.0): `--model base|tiny|auto`, default `base`. `auto` picks tiny when `navigator.deviceMemory` is 4 GB or less. Both sizes use the `_timestamped` exports, so word times work with either. Measured on the 88 s clip, CPU, whole browser, download included, two runs each:

| Model | Time | Peak growth |
|---|---|---|
| base.en | 48–52 s | 1.09–1.11 GB |
| tiny.en | 29 s | 0.79–0.80 GB |

tiny's word times also came out about 0.25 s later than base's on the same audio, so its caption highlighting is a little less precise.
