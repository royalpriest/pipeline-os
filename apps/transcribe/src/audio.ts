import { createFile, MP4BoxBuffer, type ISOFile, type Movie, type Sample, type Track } from 'mp4box';
import { downmix, Resampler, WHISPER_RATE } from './resample.ts';

export interface ExtractedAudio {
  /** 16 kHz mono PCM. */
  samples: Float32Array;
  durationSec: number;
  codec: string;
}

/** mp4box codec strings → WebCodecs codec strings. */
export function webCodecsCodec(mp4Codec: string): string | undefined {
  const c = mp4Codec.toLowerCase();
  if (c.startsWith('mp4a.40')) return mp4Codec; // AAC
  if (c === 'mp4a.6b' || c === 'mp4a.69' || c === 'mp3') return 'mp3';
  if (c === 'opus') return 'opus';
  if (c === 'flac' || c === 'fl') return 'flac';
  return undefined;
}

interface SampleEntryLike {
  esds?: { esd?: { findDescriptor(tag: number): { findDescriptor(tag: number): { data?: Uint8Array } | undefined } | undefined } };
}

/** AAC needs its AudioSpecificConfig (from the esds box) as the decoder description. */
function aacDescription(file: ISOFile, track: Track): Uint8Array | undefined {
  const trak = file.getTrackById(track.id) as unknown as { mdia: { minf: { stbl: { stsd: { entries: SampleEntryLike[] } } } } };
  const esd = trak.mdia.minf.stbl.stsd.entries[0]?.esds?.esd;
  // DecoderConfigDescriptor (tag 4) → DecoderSpecificInfo (tag 5)
  return esd?.findDescriptor(4)?.findDescriptor(5)?.data;
}

/**
 * Pulls the first audio track out of an MP4/MOV as it streams in and
 * decodes it with WebCodecs, resampling to 16 kHz mono on the fly.
 * Push byte chunks in order, then call `finish()`.
 */
export class AudioExtractor {
  readonly #file: ISOFile;
  #offset = 0;
  #decoder: AudioDecoder | undefined;
  #resampler: Resampler | undefined;
  #track: Track | undefined;
  #codec = '';
  #error: Error | undefined;
  #durationSec = 0;

  constructor() {
    // keepMdatData: most recorders write the index (moov) after the media
    // data, so mp4box must keep the bytes until it learns where the audio
    // is. That holds the whole file in memory for such videos; a later
    // version should read the vault Blob with random access instead.
    this.#file = createFile(true);
    this.#file.onError = (_module: string, message: string) => {
      // mp4box also complains about trailing bytes at the very end; once the
      // audio track is known that's harmless.
      if (!this.#track) this.#error ??= new Error(`could not read the video: ${message}`);
    };
    this.#file.onReady = (info: Movie) => this.#onReady(info);
    this.#file.onSamples = (_id: number, _user: unknown, samples: Sample[]) => this.#decode(samples);
  }

  push(chunk: Uint8Array): void {
    this.#throwIfFailed();
    // A structured-cloned view may sit inside a larger buffer; mp4box wants exactly these bytes.
    const bytes =
      chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength ? (chunk.buffer as ArrayBuffer) : chunk.slice().buffer;
    this.#file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes, this.#offset));
    this.#offset += chunk.byteLength;
  }

  async finish(): Promise<ExtractedAudio> {
    this.#file.flush();
    this.#throwIfFailed();
    if (!this.#track) {
      throw new Error(
        this.#offset === 0 ? 'the video is empty' : 'no audio track found (only MP4/MOV files with AAC, Opus, MP3 or FLAC audio are supported so far)',
      );
    }
    if (this.#decoder?.state === 'configured') await this.#decoder.flush();
    this.#decoder?.close();
    this.#throwIfFailed();
    const samples = this.#resampler?.finish() ?? new Float32Array(0);
    return { samples, durationSec: this.#durationSec || samples.length / WHISPER_RATE, codec: this.#codec };
  }

  #onReady(info: Movie): void {
    const track = info.audioTracks[0];
    if (!track) return;
    const codec = webCodecsCodec(track.codec);
    if (!codec) {
      this.#error = new Error(`unsupported audio codec ${track.codec}`);
      return;
    }
    this.#track = track;
    this.#codec = codec;
    this.#durationSec = track.duration / track.timescale;
    const sampleRate = track.audio?.sample_rate ?? 48_000;
    const numberOfChannels = track.audio?.channel_count ?? 2;
    const description = codec.startsWith('mp4a.40') ? aacDescription(this.#file, track) : undefined;

    this.#decoder = new AudioDecoder({
      output: (data) => {
        try {
          this.#resampler ??= new Resampler(data.sampleRate);
          const planes: Float32Array[] = [];
          for (let ch = 0; ch < data.numberOfChannels; ch++) {
            const plane = new Float32Array(data.numberOfFrames);
            data.copyTo(plane, { planeIndex: ch, format: 'f32-planar' });
            planes.push(plane);
          }
          this.#resampler.push(downmix(planes));
        } finally {
          data.close();
        }
      },
      error: (e) => (this.#error ??= new Error(`could not decode the audio: ${e.message}`)),
    });
    this.#decoder.configure({ codec, sampleRate, numberOfChannels, ...(description && { description }) });
    this.#file.setExtractionOptions(track.id, undefined, { nbSamples: 500 });
    this.#file.start();
  }

  #decode(samples: Sample[]): void {
    const decoder = this.#decoder;
    if (!decoder || decoder.state !== 'configured') return;
    for (const s of samples) {
      if (!s.data) continue;
      decoder.decode(
        new EncodedAudioChunk({ type: 'key', timestamp: (s.cts * 1e6) / s.timescale, duration: (s.duration * 1e6) / s.timescale, data: s.data }),
      );
    }
    // Let mp4box drop sample data we have handed over.
    const last = samples.at(-1);
    if (this.#track && last) this.#file.releaseUsedSamples(this.#track.id, last.number + 1);
  }

  #throwIfFailed(): void {
    if (this.#error) throw this.#error;
  }
}
