#!/usr/bin/env node
/**
 * The owner's Settings page in Brave: shop details, opening hours (and the customer page
 * saying when the shop opens), prices (and the customer page showing them), payment QR
 * upload / hide / remove, and the pay-at-pickup limit. Everything is put back at the end.
 *
 *   node scripts/e2e-settings.mjs [webOrigin] [screenshotDir]      (HEADED=1 to watch)
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const QRCode = require('qrcode');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const API = (process.env.API_URL || 'http://localhost:4000') + '/api';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

const qrPath = join(OUT, 'esewa-qr.png');
await QRCode.toFile(qrPath, 'esewa://receive?test=1', { width: 400, margin: 2 });

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 250) : 0 });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const phone = await (await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true })).newPage();
const errors = [];
for (const p of [page, phone]) {
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
}
page.on('dialog', (d) => d.accept());
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await page.screenshot({ path: join(OUT, 'failure-settings.png'), fullPage: true }).catch(() => undefined);
  if (errors.length) console.error(errors.join('\n'));
  await browser.close();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

const section = (name) => page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });
const saveIn = async (name) => {
  await section(name).getByRole('button', { name: 'Save' }).click();
  await section(name).getByRole('status').filter({ hasText: 'Saved' }).waitFor();
};

await page.goto(`${WEB}/dashboard/login`);
await page.getByLabel('Phone number').fill('9800000000');
await page.getByLabel('Password').fill('print1234');
await page.getByRole('button', { name: 'Log in' }).click();
await page.getByText('Live', { exact: true }).waitFor();
await page.getByRole('link', { name: 'Settings' }).click();
await page.getByRole('heading', { name: 'Prices' }).waitFor();
await page.screenshot({ path: join(OUT, '9a-settings.png'), fullPage: true });
ok('Settings opened from the board');

// Shop details.
const address = section('Shop').getByLabel('Address');
const oldAddress = await address.inputValue();
await address.fill('New Baneshwor, Kathmandu');
await saveIn('Shop');
await phone.goto(`${WEB}/s/sharma-photocopy`);
await phone.getByText('New Baneshwor, Kathmandu').waitFor();
ok('address saved; the shop page shows it');

// Opening hours: every day closed -> customers see "Closed right now" and can't start an order.
await section('Opening hours').getByLabel('Take orders only during opening hours').check();
for (const day of ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
  await section('Opening hours').getByRole('checkbox', { name: day }).uncheck();
}
// Then open only on one other weekday, so "opens <day> at 10:00" shows.
const dayIdx = (new Date(Date.now() + (5 * 60 + 45) * 60_000).getUTCDay() + 3) % 7;
const openDay = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dayIdx];
await section('Opening hours').getByRole('checkbox', { name: openDay }).check();
await section('Opening hours').getByLabel(`${openDay} opening time`).fill('10:00');
await section('Opening hours').getByLabel(`${openDay} closing time`).fill('18:00');
await saveIn('Opening hours');
await phone.reload();
await phone.getByText('Closed right now').waitFor();
await phone.getByText(`Opens ${openDay} at 10:00`).waitFor();
await phone.screenshot({ path: join(OUT, '9b-shop-closed-by-hours.png'), fullPage: true });
const res = await fetch(`${API}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shopSlug: 'sharma-photocopy' }) });
if (res.status !== 409) throw new Error(`order creation while closed returned ${res.status}`);
await section('Opening hours').getByLabel('Take orders only during opening hours').uncheck();
await saveIn('Opening hours');
await phone.reload();
await phone.getByText('Open now').waitFor();
ok(`opening hours: closed today -> customers see "Opens ${openDay} at 10:00" and can't order; schedule removed -> open again`);

// Prices.
const bwOne = section('Prices').getByLabel('B/W, One side, rupees per page side');
await bwOne.fill('2.5x');
await section('Prices').getByRole('button', { name: 'Save' }).click();
await section('Prices').getByText('Enter prices like 2 or 1.50.').waitFor();
await bwOne.fill('3');
await saveIn('Prices');
await phone.reload();
await phone.getByText('Rs 3').first().waitFor();
await bwOne.fill('2');
await saveIn('Prices');
ok('a bad price is refused; Rs 3 shows on the shop page; put back to Rs 2');

// Payment QR codes.
const pay = section('Payment');
await pay.getByLabel('Wallet or bank').fill('eSewa');
await pay.getByLabel('QR image (PNG or JPG, up to 2 MB)').setInputFiles(qrPath);
await pay.getByRole('button', { name: 'Add QR code' }).click();
const card = pay.locator('li', { hasText: 'eSewa' });
await card.getByRole('img', { name: 'eSewa QR code' }).waitFor();
await page.waitForFunction(() => [...document.querySelectorAll('img')].some((i) => i.alt === 'eSewa QR code' && i.complete && i.naturalWidth > 0));
await page.screenshot({ path: join(OUT, '9c-settings-qr.png'), fullPage: true });
await card.getByRole('checkbox').click(); // saves at once; the box follows the server's answer
await card.getByText('Hidden').waitFor();
await card.getByRole('button', { name: 'Remove' }).click();
await card.waitFor({ state: 'detached' });
ok('eSewa QR uploaded (image loads from R2), hidden, removed');

// Pay at pickup limit.
const limit = pay.getByLabel('Only for orders up to');
await limit.fill('150');
await saveIn('Payment');
const shopView = await (await fetch(`${API}/shops/sharma-photocopy`)).json();
if (shopView.payment.payAtPickup?.limitPaisa !== 15000) throw new Error(`pay-at-pickup limit is ${shopView.payment.payAtPickup?.limitPaisa}`);
await limit.fill('100');
await saveIn('Payment');
ok('pay-at-pickup limit Rs 150 saved; put back to Rs 100');

await address.fill(oldAddress);
await saveIn('Shop');

// Reports: from the board, this month's totals and the CSV download.
await page.getByRole('link', { name: 'Back to the board' }).click();
await page.getByRole('link', { name: 'Reports' }).click();
await page.getByRole('button', { name: 'This month' }).click();
await page.getByRole('row', { name: /^Total/ }).waitFor();
await page.waitForFunction(() => !document.querySelector('tbody[aria-busy]'));
await page.screenshot({ path: join(OUT, '9d-reports.png'), fullPage: true });
const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
const csv = await (await import('node:fs/promises')).readFile(await download.path(), 'utf8');
if (!csv.startsWith('Date,Orders,Pages printed,Paid (Rs)') || !/\r\nTotal,/.test(csv)) throw new Error(`unexpected CSV: ${csv.slice(0, 120)}`);
ok(`Reports: this month's totals; CSV downloaded (${csv.trim().split('\r\n').length} lines)`);
await browser.close();
if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`);
console.log(`\nSettings flow passed. Screenshots in ${OUT}`);
process.exit(0);
