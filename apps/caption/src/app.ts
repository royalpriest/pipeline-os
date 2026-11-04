import { connect, type Endpoint } from '@pipeline-os/app-sdk';
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, QUALITY_HIGH, canEncodeVideo } from 'mediabunny';
import { groupCues, wordsForClip, type Segment } from './cues.ts';
import { FONT_ASSET, loadCaptionFont } from './font.ts';
import { drawCaption, type Position } from './render.ts';

interface Clip {
  source: string;
  start: number;
  end: number;
  aspect: string;
  title?: string;
  mime?: string;
  blob?: Blob;
}

/**
 * Clip[] → Clip[] with the words burnt in. Reads the Transcript through the
 * kernel (the nearest one in the clips' lineage), works out which words fall
 * in each clip, and redraws every frame with the current caption on top.
 * Audio is copied through untouched.
 */
export function caption(endpoint?: Endpoint): void {
  const app = connect<Clip | Clip[], Clip[]>(endpoint);
  const clips: Clip[] = [];
  let cancel: (() => Promise<void>) | undefined;
  app.onKill(() => void cancel?.());

  app.onInput((chunk) => void clips.push(...(Array.isArray(chunk) ? chunk : [chunk])));

  app.onEnd(async () => {
    if (!clips.length) return app.end([]);
    const perCue = Number(app.options.words ?? 3);
    const style = { position: String(app.options.position ?? 'bottom') as Position, upper: app.options.case !== 'as-spoken' };

    // The bundled font arrives with init. If this browser can't use it in a
    // worker, captions still render, in the system's heavy sans-serif.
    let fontNote = '';
    try {
      await loadCaptionFont(await app.asset(FONT_ASSET));
    } catch (err) {
      fontNote = ` — system font: ${err instanceof Error ? err.message : String(err)}`;
    }

    app.progress(1, 'reading the transcript');
    const { item } = await app.readItem('Transcript');
    const segments = ((item.data as { segments?: Segment[] } | undefined)?.segments ?? []) as Segment[];

    for (const [i, clip] of clips.entries()) {
      if (!clip.blob) throw new Error(`clip ${i + 1} has no video`);
      const cues = groupCues(wordsForClip(segments, clip.start, clip.end), perCue);

      const input = new Input({ source: new BlobSource(clip.blob), formats: ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw new Error(`clip ${i + 1} has no video track`);
      const width = track.displayWidth;
      const height = track.displayHeight;
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D canvas is not available');

      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
      const conversion = await Conversion.init({
        input,
        output,
        video: {
          codec: (await canEncodeVideo('avc', { width, height })) ? 'avc' : 'vp9',
          bitrate: QUALITY_HIGH,
          forceTranscode: true,
          process: (sample) => {
            ctx.clearRect(0, 0, width, height);
            sample.draw(ctx, 0, 0, width, height);
            drawCaption(ctx, width, height, cues, sample.timestamp, style);
            return canvas;
          },
          processedWidth: width,
          processedHeight: height,
        },
        // Audio is copied as-is when the container allows it.
        audio: {},
      });
      if (!conversion.isValid) {
        const why = conversion.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join('; ');
        throw new Error(`can't caption clip ${i + 1} (${why || 'no usable tracks'})`);
      }
      const note = `captioning clip ${i + 1} of ${clips.length} (${cues.length} captions)${fontNote}`;
      conversion.onProgress = (p) => app.progress(2 + (98 * (i + p)) / clips.length, note);
      cancel = () => conversion.cancel();
      await conversion.execute();
      cancel = undefined;

      const buffer = (output.target as BufferTarget).buffer;
      if (!buffer) throw new Error(`captioned clip ${i + 1} came out empty`);
      await app.emit([{ ...clip, mime: 'video/mp4', blob: new Blob([buffer], { type: 'video/mp4' }) }]);
    }
    app.end();
  });
}
