// End-to-end check for the transcribe app in Chromium. Downloads ~106 MB of
// pinned assets on first run, so it is not part of CI. Needs a running
// shell and Playwright with Chromium installed where Node can require it.
//
//   node scripts/transcribe-e2e.cjs http://localhost:5173/ path/to/video.mp4 [expected phrase]
//
// PIPELINE replaces everything after the source, e.g.
//   PIPELINE="transcribe | highlights --top 2 --min 10 --max 25 | cut-shorts"
// DEVICE=webgpu|cpu|auto adds --device to transcribe; CHROMIUM_ARGS passes browser flags,
// e.g. for software WebGPU on a machine without a GPU:
//   CHROMIUM_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan --use-webgpu-adapter=swiftshader" DEVICE=webgpu ...
const { chromium } = require('playwright');
const path = require('node:path');

const [url = 'http://localhost:5173/', video, expected] = process.argv.slice(2);
if (!video) {
  console.error('usage: transcribe-e2e.cjs <shell url> <video.mp4> [expected phrase]');
  process.exit(2);
}

(async () => {
  const args = (process.env.CHROMIUM_ARGS ?? '').split(/\s+/).filter(Boolean);
  const browser = await chromium.launch({ args });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.setInputFiles('input[type=file]', video);
  const name = path.basename(video);
  await page.waitForFunction((n) => document.querySelector('input[aria-label=Pipeline]').value.includes(n), name);
  const input = page.locator('input[aria-label=Pipeline]');
  if (process.env.PIPELINE) await input.fill(`${(await input.inputValue()).split('|')[0].trim()} | ${process.env.PIPELINE}`);
  if (process.env.DEVICE) await input.fill((await input.inputValue()).replace(/\btranscribe\b/, `transcribe --device ${process.env.DEVICE}`));
  const started = Date.now();
  await page.click('button[type=submit]');

  // Report ps progress until the run finishes.
  let last = '';
  for (;;) {
    const state = await page.locator('[data-testid=run] .badge').first().textContent();
    const note = await page
      .locator('[data-testid=ps-row][data-app=transcribe]')
      .first()
      .evaluate((tr) => tr.querySelector('td:nth-child(4)')?.getAttribute('title') ?? '')
      .catch(() => '');
    if (note && note !== last) console.log(`[${((Date.now() - started) / 1000).toFixed(0)}s] ${note}`);
    last = note || last;
    if (!['checking', 'running'].includes(state)) break;
    await page.waitForTimeout(1000);
  }

  const run = (await page.locator('[data-testid=run]').first().innerText()).trim();

  // For Clip[] results: every clip must load and play as video.
  const clips = await page.locator('[data-testid=run] video[data-testid=clip]').evaluateAll((videos) =>
    Promise.all(
      videos.map(
        (v) =>
          new Promise((resolve) => {
            const done = () => resolve({ width: v.videoWidth, height: v.videoHeight, seconds: Math.round(v.duration * 10) / 10 });
            if (v.readyState >= 1) done();
            else {
              v.addEventListener('loadedmetadata', done, { once: true });
              v.addEventListener('error', () => resolve({ error: v.error?.message ?? 'cannot play' }), { once: true });
            }
          }),
      ),
    ),
  );
  if (clips.length) console.log('\n--- clips ---\n' + clips.map((c, i) => `clip ${i + 1}: ${JSON.stringify(c)}`).join('\n'));
  console.log(`\n--- result after ${((Date.now() - started) / 1000).toFixed(1)}s ---\n${run}`);
  if (errors.length) console.log('\n--- page errors ---\n' + errors.join('\n'));
  const notes = await page.evaluate(() =>
    globalThis.pipelineOS.kernel.ps().flatMap((p) => p.log.filter((l) => l.kind === 'read').map((l) => l.message)),
  );
  console.log('\n--- reads ---\n' + notes.join('\n'));
  // Word times: the newest transcript should have one for every word.
  const words = await page.evaluate(async () => {
    const [t] = await globalThis.pipelineOS.vault.list({ type: 'Transcript', limit: 1 });
    const segs = t?.data?.segments ?? [];
    const all = segs.flatMap((s) => s.words ?? []);
    return { segments: segs.length, untimed: segs.filter((s) => !s.words?.length).length, count: all.length, first: all.slice(0, 6) };
  });
  if (words.segments) {
    const fmt = (w) => `${w.text} ${w.start.toFixed(2)}–${w.end.toFixed(2)}`;
    console.log(`\n--- word times ---\n${words.count} words in ${words.segments} segments: ${words.first.map(fmt).join(', ')}…`);
  }
  await browser.close();
  if (!run.includes('done')) process.exit(1);
  if (clips.some((c) => c.error || !c.width)) {
    console.error('a clip did not play');
    process.exit(1);
  }
  if (words.untimed) {
    console.error(`${words.untimed} transcript segments have no word times`);
    process.exit(1);
  }
  if (expected && !run.toLowerCase().includes(expected.toLowerCase())) {
    console.error(`expected the transcript to contain "${expected}"`);
    process.exit(1);
  }
  console.log('\nOK: the pipeline finished');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
