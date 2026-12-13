#!/usr/bin/env node
/**
 * ID card copy in the browser, on a phone: start from the shop page, take the front and back
 * photos (rendered cards lying turned on a table), let the phone find the corners, add to the
 * order, and see the straightened page and its price. Choosing A3 and moving a corner updates the
 * live preview and price; the paper can be changed again in the order. Also checks the API refuses
 * crossed corners.
 *
 *   HEADED=1 node scripts/e2e-idcard.mjs [webBase] [shotsDir]
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const sharp = require('sharp');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const API = (process.env.API_URL || 'http://localhost:4000') + '/api';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

/** A card turned by `deg` on a wooden table, as a phone photo. */
async function cardPhoto(label, deg, path) {
  const card = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="856" height="540"><rect width="856" height="540" rx="30" fill="#f4f1e6"/><rect x="40" y="40" width="200" height="250" fill="#5d6b78"/><text x="280" y="110" font-size="56" font-family="sans-serif" fill="#17212B">${label}</text><rect x="280" y="160" width="500" height="22" fill="#c2306b"/><rect x="280" y="220" width="420" height="22" fill="#17212B"/><rect x="40" y="380" width="776" height="110" fill="#0a7c8c"/></svg>`,
  );
  const turned = await sharp(card).rotate(deg, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const m = await sharp(turned).metadata();
  await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#8a5a3c' } })
    .composite([{ input: turned, left: Math.round(800 - m.width / 2), top: Math.round(600 - m.height / 2) }])
    .jpeg({ quality: 88 })
    .toFile(path);
}
const frontPath = join(OUT, 'card-front.jpg');
const backPath = join(OUT, 'card-back.jpg');
await cardPhoto('FRONT', 14, frontPath);
await cardPhoto('BACK', -9, backPath);

// The API refuses corners that cross over.
{
  const order = await (await fetch(`${API}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shopSlug: 'sharma-photocopy' }) })).json();
  const side = { fileName: 'a.jpg', contentType: 'image/jpeg', size: 1000, corners: [[0.1, 0.1], [0.9, 0.9], [0.9, 0.1], [0.1, 0.9]] };
  const res = await fetch(`${API}/orders/${order.id}/id-cards`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ doc: 'card', front: side, back: side }) });
  const body = await res.json();
  if (res.status !== 400 || !/cross over/.test(JSON.stringify(body))) throw new Error(`crossed corners not refused: ${res.status} ${JSON.stringify(body)}`);
  ok('API refuses crossed corners');
}

// The owner offers A3 (Rs 20 B/W one side).
async function call(method, path, body, token) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
  return json;
}
const { accessToken: token } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const settings = await call('GET', '/shop/settings', undefined, token);
const a3 = (price) => ['bw', 'color'].flatMap((colorMode) => ['single', 'double'].map((sides) => ({ paperSize: 'A3', colorMode, sides, pricePerPagePaisa: price && colorMode === 'bw' && sides === 'single' ? price : null })));
await call('PUT', '/shop/prices', { minOrderPaisa: settings.minOrderPaisa, rules: settings.prices, sizeRules: a3(2000) }, token);
ok('owner offers A3 at Rs 20 (B/W, one side)');

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 250) : 0 });
const phone = await (await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true })).newPage();
const errors = [];
phone.on('pageerror', (e) => errors.push(e.message));
phone.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await phone.screenshot({ path: join(OUT, 'failure-idcard.png'), fullPage: true }).catch(() => undefined);
  await browser.close();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

await phone.goto(`${WEB}/s/sharma-photocopy`);
await phone.getByText(/ID card copy:/).waitFor();
await phone.getByRole('button', { name: 'ID card copy' }).click();
await phone.getByRole('heading', { name: 'ID card copy' }).waitFor();
await phone.getByText('These are sensitive photos').waitFor();
ok('shop page → ID card copy screen, with the deletion rule');

await phone.locator('input[type=file]').first().setInputFiles(frontPath);
await phone.getByText('Check that the corners sit on the corners of the card').waitFor();
ok('front: corners found on the phone');
// Nudge one corner with the keyboard and back again: handles respond.
const handle = phone.getByRole('button', { name: /Front: top left corner/ });
const before = await handle.getAttribute('style');
await handle.focus();
await phone.keyboard.press('ArrowRight');
if ((await handle.getAttribute('style')) === before) throw new Error('arrow key did not move the corner');
await phone.keyboard.press('ArrowLeft');
ok('corner handle moves with the arrow keys');

await phone.locator('section[aria-label="Back"] input[type=file]').setInputFiles(backPath);
await phone.locator('section[aria-label="Back"]').getByText('Check that the corners').waitFor();
await phone.screenshot({ path: join(OUT, 'i1-corners.png'), fullPage: true });
ok('back: corners found');

// The live preview and price: A4 B/W first, then A3; colour isn't offered on A3, so it's refused.
const preview = phone.getByRole('img', { name: 'How it prints' });
await preview.waitFor();
await phone.getByText('Rs 2 a copy · A4 · B/W').waitFor();
const snap = () => preview.evaluate((c) => c.toDataURL());
const a4Ratio = await preview.evaluate((c) => c.height / c.width);
await phone.locator('label', { hasText: /^A3$/ }).click();
await phone.getByText('Rs 20 a copy · A3 · B/W').waitFor();
await phone.getByRole('button', { name: 'Add to order · Rs 20' }).waitFor();
const a3Ratio = await preview.evaluate((c) => c.height / c.width);
if (Math.abs(a4Ratio - 297 / 210) > 0.01 || Math.abs(a3Ratio - 420 / 297) > 0.01) throw new Error(`preview page shape wrong: ${a4Ratio}, ${a3Ratio}`);
await phone.locator('label', { hasText: /^Colour$/ }).click();
await phone.getByText('This shop does not print that').waitFor();
if (await phone.getByRole('button', { name: /^Add to order/ }).isEnabled()) throw new Error('Add to order enabled for an unpriced choice');
await phone.locator('label', { hasText: /^B\/W$/ }).click();
ok('paper choice: A4 Rs 2, A3 Rs 20; colour on A3 refused');

// Editing in the preview: a corner moved → the preview changes; Turn → it changes again.
const first = await snap();
const back = phone.getByRole('button', { name: /Back: top left corner/ });
await back.focus();
for (let i = 0; i < 6; i++) await phone.keyboard.press('Shift+ArrowRight');
await phone.waitForFunction((before) => document.querySelector('canvas[aria-label="How it prints"]').toDataURL() !== before, first);
const moved = await snap();
await phone.locator('section[aria-label="Back"]').getByRole('button', { name: 'Turn' }).click();
await phone.waitForFunction((before) => document.querySelector('canvas[aria-label="How it prints"]').toDataURL() !== before, moved);
await phone.locator('section[aria-label="Back"]').getByRole('button', { name: 'Turn' }).click();
await phone.locator('section[aria-label="Back"]').getByRole('button', { name: 'Turn' }).click();
await phone.locator('section[aria-label="Back"]').getByRole('button', { name: 'Turn' }).click();
for (let i = 0; i < 6; i++) await phone.keyboard.press('Shift+ArrowLeft');
await back.focus();
for (let i = 0; i < 6; i++) await phone.keyboard.press('Shift+ArrowLeft');
await preview.scrollIntoViewIfNeeded();
await phone.screenshot({ path: join(OUT, 'i1b-preview-a3.png'), fullPage: false });
ok('preview follows corner moves and Turn');

await phone.getByRole('button', { name: /^Add to order/ }).click();
await phone.waitForURL((u) => !u.search.includes('step=idcard'), { timeout: 60_000 });
const row = phone.locator('li', { hasText: 'ID card copy' });
await row.getByText('Card, front and back on one A3 page').waitFor({ timeout: 60_000 });
await row.getByText('Rs 20', { exact: true }).waitFor();
ok('added on A3 at Rs 20');
// Changed my mind: back to A4 in the order; the page is rebuilt.
await row.locator('label', { hasText: /^A4$/ }).click();
await row.getByText('Card, front and back on one A4 page').waitFor({ timeout: 60_000 });
await row.getByText('Rs 2', { exact: true }).waitFor();
if (await row.getByText('Both sides').count()) throw new Error('Sides offered for an ID card copy');
await row.locator('img').evaluate((img) => img.complete || new Promise((r) => img.addEventListener('load', r, { once: true })));
await phone.screenshot({ path: join(OUT, 'i2-files.png'), fullPage: true });
ok('paper changed to A4 in the order: rebuilt, Rs 2, no sides option');

// The straightened page, as the worker built it.
const thumb = await row.locator('img').getAttribute('src');
await sharp(Buffer.from(await (await fetch(thumb)).arrayBuffer())).resize({ height: 640 }).toFile(join(OUT, 'i3-sheet-preview.png'));
ok('preview saved');

await phone.getByRole('button', { name: 'Continue to payment' }).click();
await phone.getByRole('heading', { name: 'How do you want to pay?' }).waitFor();
ok('continues to payment');

await call('PUT', '/shop/prices', { minOrderPaisa: settings.minOrderPaisa, rules: settings.prices, sizeRules: a3(null) }, token);
ok('A3 turned off again');
if (errors.length) throw new Error(`browser errors: ${errors.join(' | ')}`);
await browser.close();
console.log(`\nAll good. Screenshots in ${OUT}`);
