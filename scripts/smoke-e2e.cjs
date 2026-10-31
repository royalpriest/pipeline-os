// Browser smoke test for the Phase 0 "Done when" list. Needs a running shell
// (pnpm dev, or pnpm build && pnpm preview) and Playwright with Chromium
// installed where Node can require it. Usage:
//   node scripts/smoke-e2e.cjs http://localhost:5173/

const { chromium } = require('playwright');
const url = process.argv[2] || 'http://localhost:5173/';
const expect = (text, ...needles) => {
  for (const n of needles) if (!text.includes(n)) throw new Error(`expected ${JSON.stringify(n)} in: ${text}`);
};
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('input[aria-label=Pipeline]');
  const runCmd = async (cmd) => {
    await page.fill('input[aria-label=Pipeline]', cmd);
    await page.click('button[type=submit]');
  };
  // 1. upper | wordcount
  await runCmd('vault:hello.txt | upper | wordcount');
  await page.waitForSelector('[data-testid=run] .badge.done, [data-testid=run] .badge.failed, [data-testid=run] .badge.refused', { timeout: 15000 });
  const first = page.locator('[data-testid=run]').first();
  const run1 = (await first.innerText()).replace(/\n+/g, ' | ');
  console.log('RUN1:', run1);
  expect(run1, 'done', 'hello.txt', 'upper@1.0.0', 'wordcount@1.0.0');
  const result = (await first.locator('[data-testid=result]').innerText()).replace(/\s+/g, ' ').trim();
  if (result !== 'Number 6') throw new Error(`expected result "Number 6", got "${result}"`);
  // 2. refused
  await runCmd('vault:hello.txt | wordcount | upper');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=run]').length === 2 && document.querySelector('[data-testid=run] .badge').textContent !== 'checking');
  const run2 = (await page.locator('[data-testid=run]').first().innerText()).replace(/\n+/g, ' | ');
  console.log('RUN2:', run2);
  expect(run2, 'refused', 'step 3 (upper@1.0.0) takes Text, but step 2 (wordcount@1.0.0) outputs Number');
  // 3. kill
  await runCmd('vault:hello.txt | sleep --ms 30000 | upper');
  await page.waitForSelector('[data-testid=ps-row][data-app=sleep][data-status=running] progress', { timeout: 10000 });
  await page.waitForTimeout(500);
  await page.click('[data-testid=ps-row][data-app=sleep] button');
  await page.waitForSelector('[data-testid=ps-row][data-app=sleep][data-status=killed]', { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('[data-testid=run] .badge').textContent === 'killed');
  const run3 = (await page.locator('[data-testid=run]').first().innerText()).replace(/\n+/g, ' | ');
  console.log('RUN3:', run3);
  expect(run3, 'killed', 'killed by user');
  console.log('PS:', (await page.locator('table.ps').innerText()).replace(/\n+/g, ' | '));
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT, fullPage: true });
  if (process.env.VERBOSE) console.log(logs.join('\n'));
  await browser.close();
  console.log('OK: all Phase 0 browser checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
