# Pipeline OS — Claude Code Handoff

> Claude Code reads this file automatically at the start of every session.

## What we're building

**Pipeline OS: Unix pipes for web apps.** Small, sandboxed web apps declare a typed input and output (`Video → Transcript`). Users chain them with pipes, and data stays local:

```
vault:stream.mp4 | transcribe | highlights --top 5 | cut-shorts | caption
```

- **First market:** solo video creators who turn long videos and streams into Shorts, Reels and TikToks.
- **Positioning:** "Zapier connects companies. Pipeline OS connects your tools, and your files never leave your hands."
- **Full design doc:** https://claude.ai/artifact/EDCodRMRRSdqKW8JmGDwaT

## Core principles (use these to settle design questions)

1. **Types are the product.** A shared, versioned type catalogue lets any app connect to any other.
2. **Lineage on everything.** Every output records its input items and the app version that made it.
3. **Local first.** Processing and storage stay in the browser by default. Cloud steps are opt-in.
4. **Small apps, one job.** An app is a web page plus a `pipe.json` manifest.
5. **Two shells, one engine.** The text shell and the visual canvas both compile to the same pipeline JSON.
6. **Apps never talk to each other.** All data goes through the kernel.

## Architecture

```
Shells (text shell, visual canvas)
        │  pipeline file (JSON)
        ▼
Kernel (TypeScript, in the browser)
  ├─ Pipe runtime        – runs steps in order, streams chunks
  ├─ Type registry       – validates output→input before running
  ├─ Permission manager  – per-type read access, network off by default
  └─ Process manager     – ps / kill, logs every read/write
        │ postMessage (typed)        │ data + lineage
        ▼                            ▼
Sandboxed apps                   Vault
(iframes for UI apps,            (IndexedDB via Dexie + OPFS for large
 web workers for headless)        files; lineage graph)
```

## Stack

TypeScript (strict), Vite, React (shells only), Dexie (IndexedDB), OPFS for large blobs, Vitest for tests. Later: ffmpeg.wasm, transformers.js (Whisper), WebGPU. Package manager: pnpm workspaces.

## Repo layout

```
/packages
  /kernel        # runtime, type registry, permissions, process manager, protocol
  /vault         # Dexie schema, blob storage, lineage graph
  /types         # shared type catalogue + manifest/pipeline JSON schemas
  /app-sdk       # tiny helper for app authors (handshake, receive input, emit output)
  /shell         # React app: text shell, ps view, family-tree view (canvas later)
/apps            # first-party apps, each with pipe.json
  /upper         # Phase 0 dummy: Text → Text (uppercase)
  /wordcount     # Phase 0 dummy: Text → Number
  /sleep         # Phase 0 dummy: Text → Text after a delay (for testing kill)
  /transcribe    # Phase 1: Video → Transcript (Mediabunny + WebCodecs for audio, Whisper via transformers.js)
  /highlights    # Phase 1: Transcript → Highlight[] (text heuristics, no model)
  /cut-shorts    # Phase 1: Highlight[] → Clip[] (reads the source Video; WebCodecs via Mediabunny)
  /caption       # Phase 1: Clip[] → Clip[] with burnt-in captions (reads the Transcript)
  /export        # Phase 1: Clip[] → File (a ZIP of MP4s, .srt files and clips.csv)
```

## Key formats

**App manifest (`pipe.json`)**
```json
{
  "id": "cut-shorts",
  "version": "1.2.0",
  "entry": "./index.html",
  "kind": "worker | iframe",
  "input": "Highlight[]",
  "output": "Clip[]",
  "options": { "aspect": { "type": "enum", "values": ["9:16", "1:1"], "default": "9:16" } },
  "permissions": { "read": ["Video"], "network": false, "maxMemoryMB": 1024 },
  "runs": "local",
  "assets": { "model.onnx": { "url": "https://…", "sha256": "…", "bytes": 123 } }
}
```

`assets` are fetched by the kernel (never the app), verified against `sha256`, cached in OPFS and passed to the app as Blobs: in `init` by default, or only when the app asks (`request-asset`) for assets marked `"load": "request"` (e.g. weights for one device).

**Pipeline file**
```json
{
  "name": "Stream to Shorts",
  "steps": [
    { "source": "vault:stream.mp4" },
    { "app": "transcribe@^2" },
    { "app": "highlights@^1", "options": { "top": 5 } },
    { "app": "cut-shorts@^1", "options": { "aspect": "9:16" } },
    { "app": "caption@^3" }
  ]
}
```

**Type rule:** a step connects only if the previous output type matches its input type. On a mismatch, refuse before anything runs and say which types failed.

**Vault item (minimum)**
```ts
interface VaultItem {
  id: string;            // uuid
  type: string;          // e.g. "Transcript"
  data?: unknown;        // small JSON payloads
  blobRef?: string;      // OPFS path for large files
  parents: string[];     // input item ids (lineage)
  producedBy?: { app: string; version: string; runId: string };
  createdAt: number;
}
```

## Kernel ↔ app protocol (postMessage, JSON)

| Direction | Message | Purpose |
|---|---|---|
| kernel → app | `init { runId, options, permissions, assets? }` | Start a run |
| app → kernel | `ready { flow? }` | Handshake done; `flow: true` opts in to flow control |
| kernel → app | `input { chunk, done }` | Stream input |
| app → kernel | `output { chunk, done }` | Stream output |
| app → kernel | `progress { pct, note }` | For the ps view |
| app → kernel | `error { message }` | Fail the step |
| app → kernel | `request-asset { name }` | Ask for one of the manifest's assets |
| kernel → app | `asset { name, blob \| error }` | The requested asset, or why not |
| app → kernel | `request-item { itemType }` | Read the nearest item of that type in the input's lineage (type must be in `permissions.read`) |
| kernel → app | `item { itemType, item, blob? \| error }` | The item (and its file), or why not; it becomes a parent of the output |
| app → kernel | `ack { n }` | Flow control: n input chunks handled, send more |
| kernel → app | `credit { n }` | Flow control: the app may send n more output chunks |
| kernel → app | `kill` | Stop the run |

Validate every message against a schema. Drop unknown or malformed messages and log them.

Flow control: an app that opts in gets at most `inputWindow` (8) unacknowledged input chunks, and at most `queueLimit` (16) of its output chunks wait for the next step; the SDK does all of this, and `await app.emit()` is what passes the pressure upstream. Apps that don't opt in are fed and drained without limits.

Files inside JSON items: apps send and receive them as `blob` fields (Blobs); the vault stores `blobRef` paths instead and the kernel converts both ways.

## Phase 0, kernel (done)

**Goal:** two dummy apps pipe a text file end to end through the real kernel, with lineage recorded.

### Tasks
- [x] Set up the pnpm monorepo, TypeScript strict, Vitest and ESLint
- [x] `types`: JSON schemas + TS types for the manifest, pipeline and protocol messages; start the catalogue with `Text`, `Number`, `Video`, `Transcript`, `Highlight`, `Clip` (Phase 1 added `File`)
- [x] `vault`: Dexie schema, put/get/list, OPFS blob storage, `lineage(id)` returning ancestors and descendants
- [x] `kernel/registry`: load manifests and validate type compatibility across a pipeline
- [x] `kernel/runtime`: run a pipeline step by step, streaming chunks, storing each output in the vault with `parents` + `producedBy`
- [x] `kernel/sandbox`: start worker apps (iframe apps can come later); enforce no network for workers where possible; timeouts and `kill`
- [x] `kernel/process`: in-memory process table (runId, app, status, progress, items read/written)
- [x] `app-sdk`: `onInput`, `emit`, `progress` helpers
- [x] Dummy apps `upper` (Text→Text) and `wordcount` (Text→Number)
- [x] `shell` (minimal): a text input that parses `vault:file.txt | upper | wordcount`, runs it, and shows the result, a `ps` list and the lineage of the result

### Done when
- `vault:hello.txt | upper | wordcount` returns the right number in the shell
- The result's lineage shows hello.txt → upper output → wordcount output, with app versions
- `vault:hello.txt | wordcount | upper` is refused before running, with a clear type error
- Killing a long-running step stops it and marks it `killed` in `ps`
- Unit tests cover the registry, the runtime and the vault lineage

Phase 0 is done.

## Phase 1, MVP (Stream to Shorts) (done)
Apps: `transcribe` (Whisper via transformers.js/WebGPU), `highlights`, `cut-shorts` (WebCodecs), `caption`, `export`. Plus the family-tree view. Gate: a 30-minute video becomes 5 captioned clips on a laptop.

### Tasks
- [x] Kernel-managed assets (`pipe.json` `assets`, verified + cached in OPFS) and an idle timeout instead of a wall-clock limit
- [x] `transcribe`: Video → Transcript with Whisper base.en (q8, WASM, one thread)
- [x] On-request assets (`"load": "request"`, `app.asset(name)`), so each device downloads only its own weights
- [x] `transcribe` on WebGPU: `--device auto|webgpu|cpu` (auto picks WebGPU when there is an adapter, falls back to CPU). fp32 encoder + q4 decoder; works on any adapter (no shader-f16)
- [x] Random-access reads of vault Blobs for apps: stored files reach the next app as one Blob (a handle to OPFS), not streamed bytes; transcribe reads only the audio through Mediabunny, so a long recording no longer sits in memory (and WebM/MKV/MP3/WAV/OGG now work)
- [x] Investigate Whisper's ~1 GB peak on the CPU path: no avoidable copies; it is ONNX Runtime's WASM heap (77 MB of weights → 282 MB heap → 406 MB while transcribing), freed when the step ends. Numbers and options in `docs/whisper-memory.md`
- [x] `--model base|tiny|auto` (owner chose to add tiny): default base; auto picks tiny when `navigator.deviceMemory` ≤ 4 GB. Both are `_timestamped` exports; assets named `<size>/<path>`, all on request
- [x] Backpressure between steps: credit-based flow control (`ready { flow }`, `ack`, `credit`); a slow step pauses the ones before it, back to the source; `ps` records each step's `queuePeak`
- [x] `highlights`: Transcript → Highlight[] with `--top`, `--min`, `--max`. Heuristic v1 (hooks, specific vocabulary, emphasis, whole sentences, length, pace, fillers/repetition); no model, deterministic
- [x] Tune `highlights` on a real creator video (22-min interview vlog): v1.1 adds `substance`, grades hook/emphasis/complete, widens pace; transcribe drops hallucinated segments (> 15 words/s). Top 5: 3 good + 2 bad → 4 good + 1 neutral
- [x] Lineage-scoped reads (`request-item`, `app.readItem(type)`) and files inside JSON items (`blob` ↔ `blobRef`)
- [x] `cut-shorts`: Highlight[] → Clip[] with `--aspect 9:16|1:1|16:9`, `--fit cover|contain`, `--pad`. WebCodecs via Mediabunny (not ffmpeg.wasm: hardware encoders, no 30 MB download, no nested worker). H.264 + AAC where the browser can encode it, else Opus
- [x] `caption`: Clip[] → Clip[] with burnt-in Shorts-style captions (`--words`, `--position`, `--case`); current word highlighted; word times estimated from Whisper segments
- [x] Word-level timestamps from Whisper (`return_timestamps: 'word'`, the `_timestamped` export with cross-attentions): Transcript segments carry optional `words`, and `caption` uses them (estimating only for older transcripts)
- [x] Bundle a caption font as an asset so clips look the same on every OS: Inter Display Black (OFL, `inter-ui`), served by the shell under `/vendor/`, loaded in the worker with `FontFace`; system fonts only as a fallback
- [x] `export`: Clip[] → File, one ZIP (stored, in-house writer) with the clips named after their titles, an .srt per clip and clips.csv; the shell offers it as a download
- [x] AAC fallback for browsers whose WebCodecs can't decode it (Brave, Chromium without proprietary codecs): `packages/aac`, FFmpeg's AAC decoder in WASM, registered with Mediabunny only when needed; used by transcribe and cut-shorts
- [x] `ps` shows each step's run time
- [x] Family-tree view: any item's ancestors and descendants as a top-down graph (generations as rows, fan-out sideways, dashed curves for extra reads such as clips → source video); click a node to centre on it

Phase 1 is done, and the project was wrapped up on 2026-12-13. Since 2026-12-22 it has been public (MIT, pipeline-os.vercel.app), with occasional updates while the owner tests it. These follow-ups were never run (they need real hardware, real videos or real accounts) and are parked, not scheduled:

- [ ] Measure WebGPU speed on a real laptop GPU (only SwiftShader was available so far) and check the gate: 30 min of video well under 30 min
- [ ] Tune `highlights` on more real videos (other formats: tutorials, gaming, podcasts); consider audio energy or a small local model for moments that work on screen but read as short lines
- [ ] Check that Opus-in-MP4 clips upload to YouTube/TikTok/Instagram, or transcode audio to AAC another way (Linux Chromium has no AAC encoder)

Don't start new work, including the parked items above, unless the owner asks. Releases follow docs/maintaining.md: one PR per change, an entry in CHANGELOG.md, and `main` deploys on merge.

**Out of scope until later:** accounts, payments, mobile, collaboration, posting to social platforms, marketplace, cloud runner, MCP bridge.

## Open questions (don't block on these)
- Final product name ("Pipeline OS" is a working title)
- Browser-only vs a desktop wrapper (Tauri) for heavy video
- MCP bridge in Phase 1 or Phase 3

## Working conventions
- Small, reviewable commits; one task per branch/PR
- Claude's workflow: push each finished task to its own branch and open the PR straight away (no need to ask), watch it, and once it's merged pull `main` and start the next unchecked task in the current phase
- Tests alongside code (`*.test.ts`)
- No new dependencies without a one-line reason in the PR
- Keep the kernel framework-free; React stays in `/shell`
- Run `pnpm check` (typecheck, lint, tests) before pushing; `pnpm schemas` after changing a schema
- `pnpm --filter @pipeline-os/app-transcribe assets` after changing the Whisper model or transformers.js version
- Browser checks: `scripts/smoke-e2e.cjs` (CI) and `scripts/transcribe-e2e.cjs` (manual, downloads the model)
- Owner's existing repos that may become apps later: `royalpriest/media-vault`, `royalpriest/Football-Injury-Risk`, `royalpriest/northstar-baseball`
