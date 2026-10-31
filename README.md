# Pipeline OS

Unix pipes for web apps. Small, sandboxed apps declare a typed input and output, and you chain them with pipes. Your files stay on your device.

```
vault:hello.txt | upper | wordcount
```

This repo is at **Phase 0, kernel**: two dummy apps pipe a text file end to end through the real kernel, in web workers, with lineage recorded. See [CLAUDE.md](CLAUDE.md) for the product brief, principles and roadmap.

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

You can add your own text files to the vault from the panel on the right.

`node scripts/smoke-e2e.cjs http://localhost:5173/` checks the same three things in Chromium (it needs Playwright installed where Node can find it).

## Layout

```
packages/
  types/     type catalogue, manifest/pipeline/protocol schemas, generated JSON Schemas (schemas/)
  vault/     Dexie (IndexedDB) items, OPFS blobs, lineage(id)
  kernel/    registry, runtime, sandbox, process table, permissions, text-shell parser
  app-sdk/   connect(): handshake, onInput / onEnd / emit / end / progress
  shell/     React + Vite: prompt, ps, vault, lineage
apps/
  upper/     Text → Text
  wordcount/ Text → Number
  sleep/     Text → Text after --ms (for ps and kill)
```

## How a run works

1. The shell compiles the text to a pipeline file (`parsePipeline`).
2. The registry checks the whole pipeline before anything starts: the source exists, each app@range resolves, options match the manifest, permissions are granted, and every step's input type matches the previous output. It returns every error at once.
3. The runtime starts every step as a worker at once and streams chunks between them. Each output chunk is checked against the declared type. When a step finishes, its output goes to the vault with `parents` (its input item) and `producedBy` (app, version, runId).
4. The first failure, timeout or kill stops the rest of the pipeline.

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
- runs under a worker CSP of `default-src 'none'; script-src 'self'`, which also blocks `import()` from other origins. The Vite dev and preview servers send this header; **production hosting must send it for `assets/sandbox.worker-*.js`**.

What it does not do yet: apps share the shell's origin, so a malicious app could still `import()` another same-origin script. A separate origin per app (or iframes with `sandbox`) is the fix before third-party apps. `maxMemoryMB` is recorded but browsers cannot enforce it for workers.

## Known limits (Phase 0)

- No backpressure between steps yet; Phase 1 needs a high-water mark for video.
- Pipelines are linear: one source, one input per step.
- Apps cannot read extra vault items yet, so `permissions.read` is validated but has nothing to grant.
- iframe apps and cloud steps are refused by the registry.
