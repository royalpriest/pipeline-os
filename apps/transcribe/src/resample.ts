/** Whisper wants 16 kHz mono float PCM. */
export const WHISPER_RATE = 16_000;

/** Average the channels of planar audio into one. */
export function downmix(planes: Float32Array[]): Float32Array {
  const [first, ...rest] = planes;
  if (!first) return new Float32Array(0);
  if (!rest.length) return first;
  const out = new Float32Array(first.length);
  for (const p of planes) for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) + (p[i] ?? 0);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) / planes.length;
  return out;
}

/**
 * Converts a stream of mono samples to `outRate`, a block at a time, so a
 * long recording never sits in memory at its original rate. Each output
 * sample is the average of the input it covers (a box filter), which is
 * enough anti-aliasing for speech. Upsampling degrades to sample-and-hold.
 */
export class Resampler {
  readonly #ratio: number;
  #acc = 0;
  #need: number;
  readonly #parts: Float32Array[] = [];
  #length = 0;

  constructor(
    readonly inRate: number,
    readonly outRate: number = WHISPER_RATE,
  ) {
    if (!(inRate > 0 && outRate > 0)) throw new Error(`invalid sample rates ${inRate} → ${outRate}`);
    this.#ratio = inRate / outRate;
    this.#need = this.#ratio;
  }

  get length(): number {
    return this.#length;
  }

  push(input: Float32Array): void {
    const ratio = this.#ratio;
    const out = new Float32Array(Math.ceil(input.length / ratio) + 1);
    let n = 0;
    let acc = this.#acc;
    let need = this.#need;
    for (let i = 0; i < input.length; i++) {
      const x = input[i] as number;
      let w = 1;
      while (w > 1e-9) {
        const take = w < need ? w : need;
        acc += x * take;
        need -= take;
        w -= take;
        if (need <= 1e-9) {
          out[n++] = acc / ratio;
          acc = 0;
          need = ratio;
        }
      }
    }
    this.#acc = acc;
    this.#need = need;
    if (n) {
      this.#parts.push(out.subarray(0, n));
      this.#length += n;
    }
  }

  /** Everything so far as one array (a partial last sample is dropped). */
  finish(): Float32Array {
    const all = new Float32Array(this.#length);
    let at = 0;
    for (const p of this.#parts) {
      all.set(p, at);
      at += p.length;
    }
    this.#parts.length = 0;
    this.#parts.push(all);
    return all;
  }
}
