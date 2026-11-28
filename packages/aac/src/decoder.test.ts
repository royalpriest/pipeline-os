import { readFileSync } from 'node:fs';
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { describe, expect, it } from 'vitest';
import { ensureDecodable } from './index.ts';

// Node has no WebCodecs, so these tracks are only decodable through the WASM decoder.
async function decode(file: string) {
  const blob = new Blob([readFileSync(new URL(`../test/${file}`, import.meta.url))]);
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error('no audio track');
  expect(await ensureDecodable(track)).toBe(true);
  const left: number[] = [];
  let sampleRate = 0;
  let channels = 0;
  for await (const sample of new AudioSampleSink(track).samples()) {
    sampleRate = sample.sampleRate;
    channels = sample.numberOfChannels;
    const plane = new Float32Array(sample.numberOfFrames);
    sample.copyTo(plane, { planeIndex: 0, format: 'f32-planar' });
    left.push(...plane);
    sample.close();
  }
  return { left: Float32Array.from(left), sampleRate, channels };
}

/** Zero crossings per second / 2: the frequency of a pure tone. */
const frequency = (x: Float32Array, rate: number) => {
  let crossings = 0;
  for (let i = 1; i < x.length; i++) if ((x[i - 1] ?? 0) < 0 !== (x[i] ?? 0) < 0) crossings++;
  return crossings / 2 / (x.length / rate);
};

describe('AAC fallback decoder', () => {
  it('decodes AAC in MP4 (AudioSpecificConfig in the decoder config)', async () => {
    const { left, sampleRate, channels } = await decode('sine-440.m4a');
    expect(sampleRate).toBe(44100);
    expect(channels).toBe(2);
    expect(left.length / sampleRate).toBeCloseTo(2, 1);
    const middle = left.subarray(sampleRate / 2, (3 * sampleRate) / 2);
    expect(frequency(middle, sampleRate)).toBeCloseTo(440, -1);
    expect(Math.max(...middle)).toBeGreaterThan(0.05);
  });

  it('decodes ADTS streams', async () => {
    const { left, sampleRate, channels } = await decode('sine-440.aac');
    expect(sampleRate).toBe(44100);
    expect(channels).toBe(1);
    expect(frequency(left.subarray(sampleRate / 2, (3 * sampleRate) / 2), sampleRate)).toBeCloseTo(440, -1);
  });
});
