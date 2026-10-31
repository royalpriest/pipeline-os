import { describe, expect, it } from 'vitest';
import { ManifestSchema, defaultCatalogue, validate } from '@pipeline-os/types';
import manifest from '../pipe.json' with { type: 'json' };
import { centreCrop, clipRange, frameFor } from './geometry.ts';

const hd = { width: 1920, height: 1080 };

describe('centreCrop', () => {
  it('takes the middle 9:16 strip of a landscape video', () => {
    expect(centreCrop(hd, '9:16')).toEqual({ left: 656, top: 0, width: 608, height: 1080 });
    expect(centreCrop({ width: 1280, height: 720 }, '9:16')).toEqual({ left: 437, top: 0, width: 406, height: 720 });
  });

  it('takes the middle square, and the middle band of a portrait video for 16:9', () => {
    expect(centreCrop(hd, '1:1')).toEqual({ left: 420, top: 0, width: 1080, height: 1080 });
    expect(centreCrop({ width: 1080, height: 1920 }, '16:9')).toEqual({ left: 0, top: 656, width: 1080, height: 608 });
  });

  it('keeps the whole frame when the shapes already match', () => {
    expect(centreCrop({ width: 1080, height: 1920 }, '9:16')).toEqual({ left: 0, top: 0, width: 1080, height: 1920 });
  });
});

describe('frameFor', () => {
  it('cover: crops and never upscales beyond the source pixels', () => {
    // A 1080p landscape stream gives a 608×1080 strip: output stays 608×1080, not a blurry 1080×1920.
    expect(frameFor(hd, '9:16', 'cover')).toEqual({ crop: { left: 656, top: 0, width: 608, height: 1080 }, size: { width: 608, height: 1080 } });
    // A 4K source is scaled down to the platform size.
    expect(frameFor({ width: 3840, height: 2160 }, '9:16', 'cover').size).toEqual({ width: 1080, height: 1920 });
    // A 720p source keeps its 406×720 strip exactly.
    expect(frameFor({ width: 1280, height: 720 }, '9:16', 'cover').size).toEqual({ width: 406, height: 720 });
    // Already vertical: no crop.
    expect(frameFor({ width: 1080, height: 1920 }, '9:16', 'cover')).toEqual({ size: { width: 1080, height: 1920 } });
  });

  it('contain: keeps the whole picture with bars, at full platform size when that needs no upscaling', () => {
    expect(frameFor(hd, '9:16', 'contain')).toEqual({ size: { width: 1080, height: 1920 } });
    // A tiny source shrinks the frame instead of enlarging the picture.
    expect(frameFor({ width: 320, height: 240 }, '9:16', 'contain')).toEqual({ size: { width: 320, height: 568 } });
  });

  it('always gives even dimensions (encoders need them)', () => {
    for (const src of [hd, { width: 1279, height: 721 }, { width: 333, height: 777 }]) {
      for (const aspect of ['9:16', '1:1', '16:9'] as const) {
        for (const fit of ['cover', 'contain'] as const) {
          const { size } = frameFor(src, aspect, fit);
          expect(size.width % 2, `${aspect} ${fit}`).toBe(0);
          expect(size.height % 2, `${aspect} ${fit}`).toBe(0);
        }
      }
    }
  });
});

describe('clipRange', () => {
  it('pads both ends and keeps the clip inside the video', () => {
    expect(clipRange(10, 20, 0.3, 60)).toEqual({ start: 9.7, end: 20.3 });
    expect(clipRange(0.1, 5, 0.3, 60)).toEqual({ start: 0, end: 5.3 });
    expect(clipRange(55, 59.9, 0.3, 60)).toEqual({ start: 54.7, end: 60 });
    expect(clipRange(20, 10, 0, 60)).toEqual({ start: 10, end: 20 });
  });

  it('refuses highlights outside the video', () => {
    expect(() => clipRange(70, 80, 0, 60)).toThrow(/outside the 60.0s video/);
  });
});

describe('pipe.json', () => {
  it('is a valid manifest: Highlight[] → Clip[], may read Video, no network', () => {
    expect(validate(ManifestSchema, manifest).ok).toBe(true);
    expect(manifest).toMatchObject({ input: 'Highlight[]', output: 'Clip[]', permissions: { read: ['Video'], network: false } });
  });

  it('emits Clips the catalogue accepts', () => {
    const clip = { source: 'v1', start: 9.7, end: 20.3, aspect: '9:16', title: 'Best bit', mime: 'video/mp4', blob: new Blob(['x']) };
    expect(defaultCatalogue.checkChunk('Clip[]', [clip])).toEqual({ ok: true });
  });
});
