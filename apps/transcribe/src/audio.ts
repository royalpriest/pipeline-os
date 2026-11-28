import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { ensureDecodable } from '@pipeline-os/aac';
import { downmix, Resampler, WHISPER_RATE } from './resample.ts';

export interface ExtractedAudio {
  /** 16 kHz mono PCM. */
  samples: Float32Array;
  durationSec: number;
  codec: string;
}

/**
 * Decodes the first audio track of a video (or audio) file to 16 kHz mono.
 *
 * Reads the file through Mediabunny with random access from its Blob, so
 * only the container's index and the audio packets are read: a two-hour
 * recording never sits in memory, and it doesn't matter whether the index
 * comes before or after the media data. Formats: MP4/MOV, WebM/MKV, MP3,
 * WAV, OGG, FLAC, ADTS; codecs: whatever the browser's WebCodecs decodes
 * (AAC, Opus, MP3, FLAC, Vorbis, PCM...). Where the browser can't decode
 * AAC (Brave, Chromium without proprietary codecs), a WebAssembly build of
 * FFmpeg's AAC decoder takes over (@pipeline-os/aac).
 */
export async function extractAudio(file: Blob, onProgress?: (fraction: number) => void): Promise<ExtractedAudio> {
  if (!file.size) throw new Error('the video is empty');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let track;
  try {
    track = await input.getPrimaryAudioTrack();
  } catch (err) {
    throw new Error(`could not read the video: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!track) throw new Error('no audio track found');
  const codec = track.codec ?? 'unknown';
  if (!(await ensureDecodable(track))) throw new Error(`this browser can't decode ${codec} audio`);

  const durationSec = await track.computeDuration();
  let resampler: Resampler | undefined;
  const sink = new AudioSampleSink(track);
  for await (const sample of sink.samples()) {
    try {
      resampler ??= new Resampler(sample.sampleRate);
      const planes: Float32Array[] = [];
      for (let ch = 0; ch < sample.numberOfChannels; ch++) {
        const plane = new Float32Array(sample.numberOfFrames);
        sample.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
        planes.push(plane);
      }
      resampler.push(downmix(planes));
      if (durationSec > 0) onProgress?.(Math.min(1, (sample.timestamp + sample.duration) / durationSec));
    } finally {
      sample.close();
    }
  }
  const samples = resampler?.finish() ?? new Float32Array(0);
  return { samples, durationSec: durationSec || samples.length / WHISPER_RATE, codec };
}
