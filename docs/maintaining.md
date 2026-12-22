# Maintaining Pipeline OS

A short routine for occasional updates. Nothing here needs a schedule.

## Shipping a change

1. Branch from `main` (`fix/…`, `feat/…`, `docs/…`).
2. `pnpm check`, plus the smoke test if the shell or kernel changed (see CONTRIBUTING.md).
3. Open a PR. CI runs the checks and the browser smoke test, and Vercel posts a preview link. Try that link on the devices you care about.
4. Merge. `main` deploys to pipeline-os.vercel.app on its own.
5. Add a line under a new heading in CHANGELOG.md (`## 0.1.1, <date>`). Bump the patch version for fixes and the minor version for new apps or features.

If a deploy breaks the site, open the project in Vercel, go to **Deployments**, pick the last good one and choose **Promote to Production** (instant rollback), then fix forward on a branch.

## Dependency updates

Dependabot opens at most two grouped PRs a month (npm minor and patch updates, and GitHub Actions). Merge them when CI and the preview are green. transformers.js and ONNX Runtime are excluded, because the transcribe app pins its assets' hashes. To update them, bump the version, run `pnpm --filter @pipeline-os/app-transcribe assets`, and run `scripts/transcribe-e2e.cjs` before merging.

## Testing notes

The checks that have never been run (from CLAUDE.md) are the most useful things to try:

- [ ] A 30-minute video on a laptop with a real GPU (`--device webgpu`): note the time for each step from `ps`
- [ ] `highlights` on a tutorial, a gaming stream and a podcast: how many of the top 5 are good?
- [ ] Upload a clip to YouTube Shorts, TikTok and Instagram Reels (especially from Linux Chromium, which encodes Opus instead of AAC)

Write results in an issue (one per check) so they're easy to pick up later.
