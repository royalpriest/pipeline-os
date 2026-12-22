# Pipeline OS

Unix pipes for web apps. Small, sandboxed apps declare a typed input and output, and you chain them with pipes. Your files stay on your device.

```
vault:hello.txt | upper | wordcount
```

**Try it:** [pipeline-os.vercel.app](https://pipeline-os.vercel.app). It runs entirely in your browser tab: nothing you add is uploaded.

![The shell: a patch drawn as a rack of modules, with the cables into and out of the hovered module showing](docs/images/patch-bay-dark.png)

**Status: public preview.** Phase 0 (the kernel) and Phase 1 (Stream to Shorts) are done: `transcribe | highlights | cut-shorts | caption | export` turns a long video into captioned vertical clips in a ZIP, on your device. It's updated now and then, and a few checks that need real hardware and real uploads were never run (see [Not verified](#not-verified)). Bug reports are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md), and the update routine is in [docs/maintaining.md](docs/maintaining.md). [CLAUDE.md](CLAUDE.md) has the product brief, principles and roadmap.

## Run it

Needs Node 22.12+ and pnpm 10.

```bash
pnpm install
pnpm dev          # the shell at http://localhost:5173
pnpm check        # typecheck, lint and unit tests
```

In the shell, try:

| Command | What happens |
|---|---|
| `vault:hello.txt \| upper \| wordcount` | `Number 6`, with the lineage hello.txt → upper@1.0.0 → wordcount@1.0.0 |
| `vault:hello.txt \| wordcount \| upper` | Refused before anything runs: `step 3 (upper@1.0.0) takes Text, but step 2 (wordcount@1.0.0) outputs Number` |
| `vault:hello.txt \| sleep --ms 30000 \| upper` | Runs for 30 s. Press **kill** on the sleep row in `ps`: it is marked `killed` and the rest of the pipeline `cancelled` |

### The patch bay

The shell draws the patch you type as a rack of hardware modules, one per step, and type-checks it as you type. Each module shows its `app@version`, a status light, a screen with its progress or output, knobs for its options, and in/out jacks coloured by type (Video, Transcript, Highlight[], Clip[], File, Text, Number). Cables stay hidden until you hover, focus or tap a module, and then show what it is patched to. A patch the type check refuses still draws, with a dashed red cable between the jacks that don't fit. Clips come out as a tray of cartridges. There are light and dark themes, and on a phone the rack becomes one column.

| Refused patch (light) | Phone |
|---|---|
| ![wordcount outputs Number, upper takes Text: the cable between them is dashed red](docs/images/patch-bay-refused-light.png) | <img src="docs/images/patch-bay-phone.png" alt="The rack as one column on a phone" width="260"> |

You can add your own text and video files to the vault from the panel on the right. Click any vault item, or **family tree** under a result's lineage, to see everything it came from and everything made from it: generations top to bottom, several runs from one source side by side, and dashed lines where a step also read an older item (cut-shorts reading the source video, caption reading the transcript). Click a node to centre the tree on it. Add an MP4 or MOV and the prompt fills in `vault:<file> | transcribe | highlights --top 5 | cut-shorts | caption`. The clips play in the result and can be downloaded. It runs on WebGPU when the browser offers a GPU adapter and on the CPU otherwise (`--device webgpu` or `--device cpu` to force one). The first run downloads the ONNX Runtime and the Whisper weights for that model and device (base.en: about 106 MB for the CPU, 236 MB for WebGPU; tiny.en: 70 MB and 149 MB), checks them and caches them; later runs start straight away.

`node scripts/transcribe-e2e.cjs http://localhost:5173/ video.mp4 "expected phrase"` runs transcribe in Chromium (not in CI: it downloads the model). `DEVICE=webgpu` forces the GPU path; on a machine without a GPU, `CHROMIUM_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan --use-webgpu-adapter=swiftshader"` gives Chromium a software adapter (correct, but far slower than a real GPU).

Deploys: the Vercel project's root directory is `packages/shell`; its `vercel.json` installs and builds the whole workspace from the repo root (`pnpm build`), serves `dist`, and sends the app worker its CSP header, the same one `vite preview` sends.

`node scripts/smoke-e2e.cjs http://localhost:5173/` checks the same three things in Chromium (it needs Playwright installed where Node can find it).

## Layout

```
packages/
  types/     type catalogue, manifest/pipeline/protocol schemas, generated JSON Schemas (schemas/)
  vault/     Dexie (IndexedDB) items, OPFS blobs, lineage(id)
  kernel/    registry, runtime, sandbox, process table, permissions, text-shell parser
  app-sdk/   connect(): handshake, onInput / onEnd / emit / end / progress
  aac/       AAC decoding (FFmpeg → WASM) for browsers whose WebCodecs lacks it
  shell/     React + Vite: prompt, patch bay, ps, vault, lineage, family tree
apps/
  upper/     Text → Text
  wordcount/ Text → Number
  sleep/     Text → Text after --ms (for ps and kill)
  transcribe/ Video → Transcript: Mediabunny + WebCodecs for audio, Whisper (transformers.js) for text
  highlights/ Transcript → Highlight[]: the best moments for short clips
  cut-shorts/ Highlight[] → Clip[]: trims, reframes and re-encodes each highlight from the source video
  caption/    Clip[] → Clip[]: burns the spoken words into each clip
  export/     Clip[] → File: one ZIP with the clips, an .srt for each and clips.csv
```

## How a run works

1. The shell compiles the text to a pipeline file (`parsePipeline`).
2. The registry checks the whole pipeline before anything starts: the source exists, each app@range resolves, options match the manifest, permissions are granted, and every step's input type matches the previous output. It returns every error at once.
3. The runtime starts every step as a worker at once and streams chunks between them. Each output chunk is checked against the declared type. When a step finishes, its output goes to the vault with `parents` (its input item) and `producedBy` (app, version, runId).
4. The first failure, timeout or kill stops the rest of the pipeline.

## Flow control

A slow step pauses the steps before it instead of letting their output pile up. Each app that opts in (the SDK does) has at most 8 input chunks in flight, acknowledging each once handled, and at most 16 of its output chunks wait for the next step; when the queue is full it runs out of credit and `await app.emit(...)` waits. Because an app's input handler is waiting, it stops acknowledging its own input, so the pause travels back to the source, which is read only as fast as the first app takes it. Files travel as Blobs, so a queue of 16 is a queue of handles, not of video bytes. Apps that don't opt in still work, without limits.

## Transcribe

`transcribe` runs Whisper base.en (or tiny.en, below) and records a start and end time for every word, not only for each sentence. The times come from Whisper's own alignment: transformers.js reads which audio frames the decoder attends to as it writes each word (`return_timestamps: 'word'`), which needs a model export that outputs those cross-attentions (`onnx-community/whisper-base.en_timestamped`). Words are grouped into segments of about a sentence: a segment ends after a full stop, question or exclamation mark, at a pause of 1 s or more, or at the last comma before 12 s. Non-speech tags such as `[BLANK_AUDIO]` and `(music)` are dropped. On the 88 s test clip, word times made transcription about 6 % slower and used no extra memory.

transcribe also drops Whisper's hallucinations: over silence, crosstalk or a window boundary Whisper sometimes writes text no one said ("Thanks for watching!", one line five times over, a sentence twice where two windows overlap). Its word times give it away, because the whole line is squeezed into almost no time, often exactly 0 s. Segments of two or more words faster than 15 words a second (people manage 2–5) are dropped. On the 22-minute test video that removed 27 of 478 segments: the loops, the duplicated lines and a "Thanks for watching guys!" in the middle of the video.

`--model tiny` uses Whisper tiny.en instead: on the 88 s test clip (CPU) it took 29 s instead of about 50 s and used about 28 % less memory, but it makes more mistakes and its word times are a little less precise. `--model auto` picks tiny on devices that report 4 GB of memory or less, and base otherwise. The default is `base`. Each run downloads only the model and device it uses. Measurements are in [docs/whisper-memory.md](docs/whisper-memory.md).

## Highlights

`highlights --top 5 --min 15 --max 60` scores every run of consecutive transcript segments between `--min` and `--max` seconds and returns the best `--top` that don't overlap, best first, each with a 0–1 score and a title taken from its opening sentence. It works from the text alone, so it's instant and needs no download. The score combines:

| Signal | Weight | What it looks for |
|---|---|---|
| substance | 0.20 | Full sentences rather than banter: 12+ words a sentence scores 1, 4 or fewer scores 0 |
| hook | 0.15 | Opens with a "here's why"/"if you"-style phrase (1), a real question of 6+ words (0.6) or a number (+0.3); a short question like "Did it work?" needs context (0.2) |
| specific | 0.15 | Vocabulary that is rare in the rest of the video |
| complete | 0.15 | Stands on its own: doesn't open mid-conversation ("And…", "Yeah.", "Oh my god.") or point at something unseen ("It…", "That…") |
| emphasis | 0.10 | Exclamations and intensifiers ("massive", "never"), per second: about one every 10 s is the most that counts |
| clean | 0.10 | Few fillers ("um", "you know"), no repetition loops |
| length | 0.10 | 20–45 s (narrowed to your `--min`/`--max`): room for a setup and a payoff |
| pace | 0.05 | About 2.2–4.5 words per second |

Version 1.1 was tuned on a real 22-minute interview vlog. Version 1.0, tuned on synthetic transcripts, scored almost every window near 1 on hook, emphasis and complete, so excited banter ("Did it do it? Oh my god.") outranked explanations. On that video the top 5 went from 3 good and 2 bad picks to 4 good, 1 neutral and none bad. It still misses moments that work on screen but read as short lines (a live camera demo); audio energy or a small local model could catch those later.

## Cut shorts

`cut-shorts --aspect 9:16 --fit cover --pad 0.3` reads the source video (the nearest Video in the highlights' lineage, which its manifest is allowed to read), then trims each highlight (plus `--pad` seconds either side), reframes it and re-encodes it with WebCodecs, via [Mediabunny](https://mediabunny.dev). `cover` crops the centre to fill the frame; `contain` keeps the whole picture with bars. Output is the platform size (1080×1920 for 9:16) or the source's own pixels if smaller; it never upscales. The video is read from its Blob with random access, so long recordings don't sit in memory.

Codecs: H.264 video, and AAC audio where the browser can encode it (Chrome on macOS and Windows), otherwise Opus. Linux Chromium has no AAC encoder; check that your upload target accepts Opus in MP4.

## Caption

`caption --words 3 --position bottom --case upper` reads the transcript (the nearest Transcript in the clips' lineage), works out which words fall in each clip, and redraws every frame with the current caption on top: bold white text with a black outline in Inter Display Black, the word being said in yellow, a few words at a time, never running across the end of a sentence or a pause. Audio is copied through. The font ships with the app as an asset (110 KB, SIL Open Font License, from the `inter-ui` package, served by the shell at `/vendor/inter-ui@4.1.1/`), so clips look the same whatever fonts the computer has installed; only characters it lacks, such as CJK or emoji, fall back to system fonts. Word times come from the transcript: transcribe records when each word is said (see below). For transcripts made before transcribe 1.1, which only have segment times, they are estimated by sharing each segment's time among its words by length.

## Export

`export --name shorts --srt` packs the clips into `shorts.zip`, which the shell offers as a download:

```
shorts/01-and-so-my-fellow-americans.mp4
shorts/01-and-so-my-fellow-americans.srt   captions as a separate file, for platforms that take one
shorts/02-….mp4 / .srt
shorts/clips.csv                           file, title, source video, from, to, seconds, aspect
```

Clips are numbered best first and named after their titles. The SRT lines come from the transcript (the nearest one in the clips' lineage) in clip time; sentences that only touch a clip's padding are left out. The ZIP stores files without compressing them (MP4s are already compressed) and is written in-house: no dependency.

## Assets

Apps that need big files (model weights, a WASM runtime) list them in `pipe.json`:

```json
"assets": {
  "onnx/encoder_model_quantized.onnx": { "url": "https://huggingface.co/…/resolve/<commit>/onnx/encoder_model_quantized.onnx", "sha256": "6e80…", "bytes": 23201320 }
}
```

The kernel downloads them, refuses anything whose size or SHA-256 doesn't match, caches them in OPFS by hash, and passes them to the app as Blobs. By default they arrive in `init` (`app.assets`); assets marked `"load": "request"` are downloaded only when the app calls `app.asset(name)`, so a machine with a GPU never downloads the CPU weights and vice versa. An app can only ask for names its manifest lists. Apps never get network access to fetch them themselves. Download progress shows in `ps`, and killing the step cancels the download. Files that ship with the shell use same-origin URLs, `/vendor/<package>@<version>/<path>`, served from the installed package (the version must match): the ONNX Runtime WASM for transcribe and the caption font.

For transcribe, `pnpm --filter @pipeline-os/app-transcribe assets` rewrites the pins. Run it after changing the model, its revision or the transformers.js version; a test fails if they drift.

## Writing an app

An app is a `pipe.json` plus a module:

```ts
import { connect } from '@pipeline-os/app-sdk';

const app = connect<string, string>();
app.onInput((chunk) => app.emit(chunk.toUpperCase()));
app.onEnd(() => app.end());
```

The JSON Schemas for manifests, pipelines and protocol messages are in `packages/types/schemas/`. They are generated from the runtime validators (`pnpm schemas`), and a test fails if they are out of date.

## Sandbox

Each app runs in its own module worker. Before the app's code loads, the kernel's bootstrap:

- removes network APIs (fetch, XHR, WebSocket, EventSource, WebTransport, importScripts), on the global and its prototypes, unless the user granted network to that app;
- always removes direct storage (IndexedDB, Cache Storage, OPFS) and channels to other contexts (BroadcastChannel, nested workers), so apps can only talk to the kernel;
- runs under a worker CSP of `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'`, which also blocks `import()` from other origins and `eval`, while allowing WebAssembly. The Vite dev and preview servers send this header; **production hosting must send it for `assets/sandbox.worker-*.js`**.

What it does not do yet: apps share the shell's origin, so a malicious app could still `import()` another same-origin script. A separate origin per app (or iframes with `sandbox`) is the fix before third-party apps. `maxMemoryMB` is recorded but browsers cannot enforce it for workers.

## Known limits

- cut-shorts reframes with a fixed centre crop; it doesn't follow faces or action yet.
- transcribe reads MP4/MOV, WebM/MKV, MP3, WAV, OGG and FLAC, with whatever audio codecs the browser decodes. AAC works everywhere: where the browser can't decode it (Brave, Chromium without proprietary codecs), a WebAssembly build of FFmpeg's AAC decoder takes over ([packages/aac](packages/aac/README.md)). Stored videos reach apps as Blobs read with random access, so a long recording's size doesn't matter; Whisper itself peaks at about 1 GB on the CPU.
- transcribe on the CPU (one thread) runs about 2× faster than real time in testing, so 30 minutes takes roughly 15. WebGPU speed on a real GPU hasn't been measured yet: the test machine only had SwiftShader, a software adapter.
- Pipelines are linear: one source, one input per step.
- Apps read extra vault items only from their input's lineage (`app.readItem(type)`), and only types listed in `permissions.read`.
- iframe apps and cloud steps are refused by the registry.

## Not verified

These checks need real hardware, real videos or real accounts and were never run:

- **WebGPU speed on a real laptop GPU.** Only SwiftShader has been tested. The Phase 1 gate is 30 minutes of video in well under 30 minutes.
- **Opus audio on upload.** On Linux Chromium the clips carry Opus in MP4. Check that YouTube, TikTok and Instagram accept it, or add another way to get AAC.
- **highlights on more formats.** Tuned on one interview vlog; tutorials, gaming and podcasts are untested.

## License

MIT, see [LICENSE](LICENSE). `packages/aac` bundles FFmpeg's AAC decoder under the LGPL 2.1 or later (see [its README](packages/aac/README.md)), and the fonts are under the SIL Open Font License.
