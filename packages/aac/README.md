# @pipeline-os/aac

AAC decoding for browsers that can't do it themselves. Almost every MP4 from a phone, OBS or YouTube has AAC audio, but WebCodecs in Brave, in Chromium builds without proprietary codecs and in some other browsers refuses it, so transcribe failed with "this browser can't decode aac audio" and cut-shorts dropped the audio from clips.

```ts
import { ensureDecodable } from '@pipeline-os/aac';

const track = await input.getPrimaryAudioTrack();
if (!(await ensureDecodable(track))) throw new Error(`can't decode ${track.codec} audio`);
```

`ensureDecodable` first asks the browser. Only if it can't decode the track and the track is AAC does it register a [Mediabunny custom decoder](https://mediabunny.dev/guide/supported-formats-and-codecs#custom-coders) that runs FFmpeg's AAC decoder compiled to WebAssembly. Browsers with their own AAC decoder never load it. The WASM lives in its own chunk (860 KB, 370 KB gzipped), imported on first use.

It runs in the app's own worker rather than a worker of its own, because the sandbox allows apps no nested workers. The WASM is inlined in `build/aac.js`, so it needs no network, and it fits the sandbox's CSP (`script-src 'self' 'wasm-unsafe-eval'`).

## Building

`build/aac.js` is committed, so installs never need Emscripten. To rebuild it (for a new FFmpeg, or after changing `src/bridge.c`), install [Emscripten](https://emscripten.org/docs/getting_started/downloads.html), clone FFmpeg, and run:

```bash
packages/aac/scripts/build.sh /path/to/FFmpeg
pnpm vitest run packages/aac
```

## Provenance

The committed build was made with `scripts/build.sh` from:

- FFmpeg `n7.1.1` (`db69d06eeeab4f46da15030a80d539efb4503ca8`)
- Emscripten 4.0.21
- `src/bridge.c` in this package

SHA-256 of the WASM inlined in `build/aac.js`: `e9bf1e2356f246bc0d666c1435a20255eeab246852e82951d778fc192d6676c7` (639,870 bytes).

## License

FFmpeg is LGPL 2.1 or later. This build enables only its native AAC decoder: no GPL, version 3 or nonfree parts. The license text is in [`licenses/ffmpeg`](licenses/ffmpeg). To use a modified FFmpeg, rebuild with the steps above. `src/` is part of Pipeline OS.
