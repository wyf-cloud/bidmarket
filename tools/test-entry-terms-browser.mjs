import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startDemoServer } from './preview-game.mjs';

// Run with the same PLAYWRIGHT_MODULE / GAME_CHROME options as test-game-browser.mjs.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { server, url } = await startDemoServer();
const home = new URL('/', url);
const shots = process.env.TERMS_QA_SCREENSHOTS;
let browser;
const errors = [];

async function openPage(options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  return page;
}

async function entryTerms(page) {
  const dialog = page.getByRole('dialog', { name: '服务协议' });
  await dialog.waitFor();
  assert.ok(await dialog.evaluate(el => el.matches(':modal')));
  assert.equal(await dialog.getByRole('heading', { level: 2 }).textContent(), '服务协议');
  return dialog;
}

async function dismiss(dialog) {
  await dialog.getByRole('button', { name: '已阅读，继续' }).click();
  await dialog.waitFor({ state: 'hidden' });
}

try {
  if (shots) await mkdir(shots, { recursive: true });
  browser = await chromium.launch({
    executablePath: process.env.GAME_CHROME || undefined,
    ignoreDefaultArgs: ['--disable-back-forward-cache']
  });
  const page = await openPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(home.href);
  const dialog = await entryTerms(page);
  const body = dialog.getByRole('region', { name: '协议正文' });
  assert.ok(await body.evaluate(el => document.activeElement === el));
  const original = await body.innerHTML();
  const version = await dialog.locator('#entry-terms-updated').textContent();
  const { terms: source } = await page.evaluate(async () => (await import('/assets/content.js')).CONTENT);
  assert.equal(version, `更新于 ${source.updated}`);
  assert.equal(await body.locator('.lead-small').textContent(), source.intro);
  assert.deepEqual(await body.getByRole('heading', { level: 3 }).allTextContents(), source.sections.map(s => s.h));
  assert.deepEqual(await body.locator('.legal-sec p').allTextContents(), source.sections.map(s => s.p));
  assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).overflow), 'hidden');
  if (shots) {
    await page.locator('#app h1').waitFor();
    await page.screenshot({ path: join(shots, 'entry-terms-desktop.png') });
  }
  await page.mouse.click(10, 10);
  assert.ok(await dialog.isVisible(), 'clicking the backdrop should not dismiss the prompt');
  await body.focus();
  await page.keyboard.press('Tab');
  assert.ok(await dialog.getByRole('button').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(page.url(), home.href);
  assert.notEqual(await page.locator('html').evaluate(el => getComputedStyle(el).overflow), 'hidden');

  await page.locator('.footer a[href="#/terms"]').click();
  const terms = page.locator('#app .legal');
  await terms.waitFor();
  assert.equal(await dialog.isVisible(), false, 'internal navigation must not reopen the notice');
  assert.equal(await terms.locator('.panel').innerHTML(), original);
  assert.equal(await terms.locator('.section-head span').textContent(), version);
  await page.locator('.page-foot a[href="#/privacy"]').click();
  await page.getByRole('heading', { name: '隐私政策' }).waitFor();
  await page.goBack({ waitUntil: 'commit' });
  await terms.getByRole('heading', { name: '服务协议' }).waitFor();
  assert.equal(await dialog.isVisible(), false, 'same-document history navigation must not reopen it');

  await page.reload();
  await dismiss(await entryTerms(page));
  assert.equal(new URL(page.url()).hash, '#/terms');
  await page.goto('about:blank');
  await page.goBack({ waitUntil: 'commit' });
  const revisited = await entryTerms(page);
  assert.equal(await revisited.getByRole('region').evaluate(el => el.scrollTop), 0);
  await dismiss(revisited);
  await page.close();

  const mobile = await openPage({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
  await mobile.goto(new URL('#/login', home).href);
  const mobileDialog = await entryTerms(mobile);
  const mobileBody = mobileDialog.getByRole('region', { name: '协议正文' });
  const dimensions = await mobileDialog.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const button = el.querySelector('button').getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      width: innerWidth, height: innerHeight, buttonBottom: button.bottom };
  });
  assert.ok(dimensions.left >= 0 && dimensions.right <= dimensions.width);
  assert.ok(dimensions.top >= 0 && dimensions.bottom <= dimensions.height);
  assert.ok(dimensions.buttonBottom <= dimensions.bottom);
  assert.equal(await mobileBody.innerHTML(), original);
  assert.ok(await mobileBody.evaluate(el => el.scrollHeight > el.clientHeight));
  if (shots) await mobile.screenshot({ path: join(shots, 'entry-terms-mobile.png') });
  await mobileBody.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await mobileBody.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1));
  await dismiss(mobileDialog);
  await mobile.locator('#app form').waitFor();
  assert.equal(new URL(mobile.url()).hash, '#/login');
  await mobile.close();

  const delayed = await openPage();
  await delayed.route('**/assets/app.js', route => route.abort());
  await delayed.goto(home.href);
  await dismiss(await entryTerms(delayed));
  await delayed.close();
  assert.deepEqual(errors, []);
  console.log('PASS: entry dialog, matching full terms, keyboard dismissal, reload and revisit, internal navigation, mobile direct link and scroll, app-script independence.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
