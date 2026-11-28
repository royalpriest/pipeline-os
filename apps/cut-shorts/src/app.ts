import { connect, type Endpoint } from '@pipeline-os/app-sdk';
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import { ensureDecodable } from '@pipeline-os/aac';
import { clipRange, frameFor, type Aspect, type Fit } from './geometry.ts';

interface Highlight {
  start: number;
  end: number;
  score: number;
  title?: string;
}

interface Clip {
  source: string;
  start: number;
  end: number;
  aspect: Aspect;
  title?: string;
  mime: string;
  blob: Blob;
}

/**
 * Highlight[] → Clip[]. Reads the source Video through the kernel (the
 * nearest Video in the highlights' lineage), then for each highlight trims,
 * reframes and re-encodes with WebCodecs (via Mediabunny). The video is
 * read with random access from its Blob, so a long recording never has to
 * sit in memory. Clips come out in the highlights' order (best first).
 */
export function cutShorts(endpoint?: Endpoint): void {
  const app = connect<Highlight | Highlight[], Clip[]>(endpoint);
  const highlights: Highlight[] = [];
  let cancel: (() => Promise<void>) | undefined;
  app.onKill(() => void cancel?.());

  app.onInput((chunk) => void highlights.push(...(Array.isArray(chunk) ? chunk : [chunk])));

  app.onEnd(async () => {
    if (!highlights.length) return app.end([]);
    const aspect = String(app.options.aspect ?? '9:16') as Aspect;
    const fit = String(app.options.fit ?? 'cover') as Fit;
    const pad = Number(app.options.pad ?? 0.3);

    app.progress(1, 'reading the source video');
    const { item, blob } = await app.readItem('Video');
    if (!blob) throw new Error(`the source video ${item.name ?? item.id} has no file`);
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('the source has no video track');
    // Without this, browsers that can't decode AAC would drop the audio from every clip.
    const audioTrack = await input.getPrimaryAudioTrack();
    if (audioTrack) await ensureDecodable(audioTrack);
    const duration = await input.computeDuration();
    const { crop, size } = frameFor({ width: track.displayWidth, height: track.displayHeight }, aspect, fit);

    // Prefer what every platform takes (H.264 + AAC); fall back where the browser can't encode it.
    const videoCodec = (await canEncodeVideo('avc', size)) ? 'avc' : 'vp9';
    const audioCodec = (await canEncodeAudio('aac')) ? 'aac' : 'opus';

    for (const [i, h] of highlights.entries()) {
      const range = clipRange(h.start, h.end, pad, duration);
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
      const conversion = await Conversion.init({
        input,
        output,
        trim: range,
        video: { ...(crop && { crop }), width: size.width, height: size.height, fit: fit === 'cover' ? 'cover' : 'contain', codec: videoCodec, bitrate: QUALITY_HIGH },
        audio: { codec: audioCodec, bitrate: QUALITY_HIGH },
      });
      if (!conversion.isValid) {
        const why = conversion.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join('; ');
        throw new Error(`can't convert this video (${why || 'no usable tracks'})`);
      }
      const note = `cutting clip ${i + 1} of ${highlights.length} (${size.width}×${size.height} ${videoCodec}/${audioCodec})`;
      conversion.onProgress = (p) => app.progress(2 + (98 * (i + p)) / highlights.length, note);
      cancel = () => conversion.cancel();
      await conversion.execute();
      cancel = undefined;

      const buffer = (output.target as BufferTarget).buffer;
      if (!buffer) throw new Error(`clip ${i + 1} came out empty`);
      await app.emit([
        {
          source: item.id,
          start: range.start,
          end: range.end,
          aspect,
          ...(h.title && { title: h.title }),
          mime: 'video/mp4',
          blob: new Blob([buffer], { type: 'video/mp4' }),
        },
      ]);
    }
    app.end();
  });
}
