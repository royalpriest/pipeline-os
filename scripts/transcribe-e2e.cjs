// End-to-end check for the transcribe app in Chromium. Downloads ~106 MB of
// pinned assets on first run, so it is not part of CI. Needs a running
// shell and Playwright with Chromium installed where Node can require it.
//
//   node scripts/transcribe-e2e.cjs http://localhost:5173/ path/to/video.mp4 [expected phrase]
const { chromium } = require('playwright');
const path = require('node:path');

const [url = 'http://localhost:5173/', video, expected] = process.argv.slice(2);
if (!video) {
  console.error('usage: transcribe-e2e.cjs <shell url> <video.mp4> [expected phrase]');
  process.exit(2);
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.setInputFiles('input[type=file]', video);
  const name = path.basename(video);
  await page.waitForFunction((n) => document.querySelector('input[aria-label=Pipeline]').value.includes(n), name);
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
  console.log(`\n--- result after ${((Date.now() - started) / 1000).toFixed(1)}s ---\n${run}`);
  if (errors.length) console.log('\n--- page errors ---\n' + errors.join('\n'));
  await browser.close();
  if (!run.includes('done')) process.exit(1);
  if (expected && !run.toLowerCase().includes(expected.toLowerCase())) {
    console.error(`expected the transcript to contain "${expected}"`);
    process.exit(1);
  }
  console.log('\nOK: transcribe produced a transcript');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
