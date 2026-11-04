/**
 * The Whisper sizes on offer (`--model`), English-only, as exports that also
 * output cross-attentions (needed for word times). Revisions must match the
 * ones pinned in pipe.json (scripts/pin-assets.ts). tiny: about 30 % less
 * memory and twice as fast as base, and makes more mistakes.
 */
export const MODELS = {
  base: { id: 'onnx-community/whisper-base.en_timestamped', revision: 'fa239a41836c3305f6beec180e5940f3823ff5b8' },
  tiny: { id: 'onnx-community/whisper-tiny.en_timestamped', revision: 'aeaa13760958b03fac5062f457d317d3319c3168' },
} as const;
export type ModelSize = keyof typeof MODELS;
