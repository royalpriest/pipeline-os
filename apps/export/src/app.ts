import { connect, type Endpoint } from '@pipeline-os/app-sdk';
import { clipNames, clock, csv, slug, srtForClip, type Segment } from './files.ts';
import { zip, type ZipEntry } from './zip.ts';

interface Clip {
  source: string;
  start: number;
  end: number;
  aspect: string;
  title?: string;
  mime?: string;
  blob?: Blob;
}

interface File {
  name: string;
  mime: string;
  size: number;
  blob: Blob;
}

/**
 * Clip[] → File: one ZIP with every clip as an MP4 named after its title,
 * an .srt caption file per clip (from the transcript in the clips' lineage),
 * and clips.csv listing titles, times and the source video, for writing
 * upload descriptions. Nothing leaves the device: the shell offers the ZIP
 * as a download.
 */
export function exportClips(endpoint?: Endpoint): void {
  const app = connect<Clip | Clip[], File>(endpoint);
  const clips: Clip[] = [];
  app.onInput((chunk) => void clips.push(...(Array.isArray(chunk) ? chunk : [chunk])));

  app.onEnd(async () => {
    if (!clips.length) throw new Error('there are no clips to export');
    const base = slug(String(app.options.name ?? 'shorts')) || 'shorts';
    const withSrt = app.options.srt !== false;

    // Both are optional extras: clips that didn't come from a video or a
    // transcript can still be exported.
    const transcript = withSrt ? await app.readItem('Transcript').catch(() => undefined) : undefined;
    const video = await app.readItem('Video').catch(() => undefined);
    const segments = ((transcript?.item.data as { segments?: Segment[] } | undefined)?.segments ?? []) as Segment[];
    const sourceName = video?.item.name ?? '';

    const names = clipNames(clips);
    const entries: ZipEntry[] = [];
    clips.forEach((c, i) => {
      if (!c.blob) throw new Error(`clip ${i + 1} has no video`);
      entries.push({ name: `${base}/${names[i]}.mp4`, data: c.blob });
      if (transcript) entries.push({ name: `${base}/${names[i]}.srt`, data: new Blob([srtForClip(segments, c)], { type: 'application/x-subrip' }) });
    });
    const rows: (string | number)[][] = [['file', 'title', 'source', 'from', 'to', 'seconds', 'aspect']];
    clips.forEach((c, i) =>
      rows.push([`${names[i]}.mp4`, c.title ?? '', sourceName, clock(c.start), clock(c.end), Math.round((c.end - c.start) * 10) / 10, c.aspect]),
    );
    entries.push({ name: `${base}/clips.csv`, data: new Blob([csv(rows)], { type: 'text/csv' }) });

    const blob = await zip(entries, (done, total) => app.progress((100 * done) / total, `packing ${done} of ${total} files`));
    app.end({ name: `${base}.zip`, mime: 'application/zip', size: blob.size, blob });
  });
}
