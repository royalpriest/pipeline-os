# Contributing

Pipeline OS is a solo project in public preview. It gets updated now and then, so issues are the most useful contribution: what you ran, on what, and what happened.

## Reporting a problem

Use the **Bug report** template. The things that matter most here are the browser (Chrome, Edge, Brave, Safari, Firefox and version), the device and whether it has a GPU, the pipeline you typed, and for videos the length and format.

## Pull requests

Small, focused PRs are welcome. Before opening one:

```bash
pnpm install
pnpm check                                      # typecheck, lint, unit tests
pnpm build && pnpm preview                      # then, in another terminal:
node scripts/smoke-e2e.cjs http://localhost:4173/
```

- One change per PR, with tests next to the code (`*.test.ts`).
- No new dependencies without a one-line reason in the PR.
- Keep the kernel framework-free; React stays in `packages/shell`.
- Run `pnpm schemas` after changing a schema.

Every PR gets a Vercel preview link, which is the easiest way to try it on a phone or another browser.
