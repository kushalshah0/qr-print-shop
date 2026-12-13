#!/usr/bin/env node
/**
 * Photo layouts in the browser: the owner prices a passport sheet in Settings; on a phone the
 * customer sees the price, uploads a photo, and switches it to a passport sheet and four-up.
 *
 *   HEADED=1 node scripts/e2e-layouts.mjs [webBase] [shotsDir]
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const sharp = require('sharp');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

// A portrait "photo": face in the upper middle, shoulders below.
const photoPath = join(OUT, 'passport-photo.jpg');
await sharp(
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#dfe8ec"/><ellipse cx="450" cy="470" rx="190" ry="240" fill="#c98f6b"/><rect x="170" y="820" width="560" height="380" rx="120" fill="#17212B"/></svg>`,
  ),
)
  .jpeg()
  .toFile(photoPath);

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 250) : 0 });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const phone = await (await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true })).newPage();
const errors = [];
for (const p of [page, phone]) {
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
}
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await phone.screenshot({ path: join(OUT, 'failure-layouts.png'), fullPage: true }).catch(() => undefined);
  await browser.close();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

const prices = () => page.locator('section', { has: page.getByRole('heading', { name: 'Prices', exact: true }) });
async function setPassport(colour) {
  await prices().getByLabel('Passport photo sheet, Colour, rupees per sheet').fill(colour);
  await prices().getByRole('button', { name: 'Save' }).click();
  await prices().getByRole('status').filter({ hasText: 'Saved' }).waitFor();
}

// 1. Owner sets a colour passport sheet price.
await page.goto(`${WEB}/dashboard/login`);
await page.getByLabel('Phone number').fill('9800000000');
await page.getByLabel('Password').fill('print1234');
await page.getByRole('button', { name: 'Log in' }).click();
await page.getByText('Live', { exact: true }).waitFor();
await page.getByRole('link', { name: 'Settings' }).click();
await page.getByRole('heading', { name: 'Prices' }).waitFor();
await setPassport('150');
await prices().screenshot({ path: join(OUT, 'l1-passport-price.png') });
ok('owner priced a colour passport sheet at Rs 150');

try {
  // 2. The shop page shows it.
  await phone.goto(`${WEB}/s/sharma-photocopy`);
  await phone.getByText('Rs 150 colour per A4 sheet of up to 25 photos').waitFor();
  ok('shop page lists passport photos');

  // 3. Upload a photo; it starts as a whole page.
  await phone.locator('input[type=file]').setInputFiles([photoPath]);
  await phone.waitForURL('**/o/**');
  const row = phone.locator('li', { hasText: 'passport-photo.jpg' });
  await row.getByText('Photo, fitted to the page').waitFor({ timeout: 60_000 });
  ok('photo checked: whole page');

  // 4. Passport sheet.
  await row.locator('label', { hasText: /^Passport photos$/ }).click();
  await row.getByText('8 passport photos (35 × 45 mm) on an A4 sheet').waitFor({ timeout: 60_000 });
  await row.getByText('Rs 150', { exact: true }).waitFor();
  if (await row.locator('label', { hasText: /^B\/W$/ }).count()) throw new Error('B/W offered for a colour-only passport sheet');
  if (await row.getByText('Both sides').count()) throw new Error('Sides offered for a passport sheet');
  await phone.screenshot({ path: join(OUT, 'l2-passport.png'), fullPage: true });
  ok('passport sheet: 8 photos, Rs 150, colour only, no sides');

  await row.locator('label', { hasText: /^25$/ }).click();
  await row.getByText('25 passport photos').waitFor({ timeout: 60_000 });
  ok('25 photos on the sheet');

  // 5. Four on a page.
  await row.locator('label', { hasText: /^Several on a page$/ }).click();
  await row.getByText('2 copies on one A4 page').waitFor({ timeout: 60_000 });
  await row.locator('label', { hasText: /^4 on a page$/ }).click();
  await row.getByText('4 copies on one A4 page').waitFor({ timeout: 60_000 });
  await phone.screenshot({ path: join(OUT, 'l3-four-up.png'), fullPage: true });
  ok('four on a page');

  // 6. Back to passport, and on to payment.
  await row.locator('label', { hasText: /^Passport photos$/ }).click();
  await row.getByText('8 passport photos').waitFor({ timeout: 60_000 });
  await phone.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('Continue to payment') && !b.disabled), null, { timeout: 60_000 });
  await phone.getByRole('button', { name: 'Continue to payment' }).click();
  await phone.getByRole('heading', { name: 'How do you want to pay?' }).waitFor();
  ok('continues to payment');
} finally {
  await setPassport('');
  ok('passport price removed again');
}

if (errors.length) throw new Error(`browser errors: ${errors.join(' | ')}`);
await browser.close();
console.log(`\nAll good. Screenshots in ${OUT}`);
