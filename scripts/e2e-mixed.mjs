#!/usr/bin/env node
/**
 * Mixed colour in the browser: on a phone the customer uploads a report with two colour
 * charts, takes the suggested colour pages, edits them, and goes back to all B/W.
 *
 *   HEADED=1 node scripts/e2e-mixed.mjs [webBase] [shotsDir]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { PDFDocument, rgb } = require('pdf-lib');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

const doc = await PDFDocument.create();
for (let i = 1; i <= 6; i++) {
  const page = doc.addPage([595, 842]);
  page.drawText(`Project report, page ${i}`, { x: 60, y: 780, size: 18 });
  if (i === 2 || i === 5) page.drawRectangle({ x: 80, y: 300, width: 400, height: 300, color: rgb(0.2, 0.5, 0.9) });
}
const pdfPath = join(OUT, 'project-report.pdf');
writeFileSync(pdfPath, await doc.save());

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 250) : 0 });
const phone = await (await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true })).newPage();
const errors = [];
phone.on('pageerror', (e) => errors.push(e.message));
// The refused "all pages in colour" request logs a 400; that one is expected.
phone.on('console', (m) => m.type() === 'error' && !m.text().includes('status of 400') && errors.push(m.text()));
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await phone.screenshot({ path: join(OUT, 'failure-mixed.png'), fullPage: true }).catch(() => undefined);
  await browser.close();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

await phone.goto(`${WEB}/s/sharma-photocopy`);
await phone.locator('input[type=file]').first().setInputFiles([pdfPath]);
await phone.waitForURL('**/o/**');
const row = phone.locator('li', { hasText: 'project-report.pdf' });
await row.getByText('This PDF has colour on pages 2, 5.').waitFor({ timeout: 60_000 });
await phone.screenshot({ path: join(OUT, 'm1-suggestion.png'), fullPage: true });
ok('suggests the colour pages the server found');

await row.getByRole('button', { name: 'Print those in colour' }).click();
await row.getByText('2 colour + 4 B/W pages', { exact: false }).waitFor();
await row.getByText('Colour pages:').waitFor();
await row.getByText('You get two stacks', { exact: false }).waitFor();
await phone.screenshot({ path: join(OUT, 'm2-mixed.png'), fullPage: true });
ok('mixed: 2 colour + 4 B/W, two stacks explained');

await row.getByRole('button', { name: 'Change' }).click();
await row.getByLabel('Colour pages').fill('1-6');
await row.getByRole('button', { name: 'Use these pages' }).click();
await row.getByText('Every page you print is in colour. Choose Colour instead.').waitFor();
await row.getByLabel('Colour pages').fill('5');
await row.getByRole('button', { name: 'Use these pages' }).click();
await row.getByText('1 colour + 5 B/W pages', { exact: false }).waitFor();
ok('edited to page 5 only, after a refusal for all pages');

await row.locator('label', { hasText: /^B\/W$/ }).click();
await row.getByText('This PDF has colour on pages 2, 5.').waitFor();
if (await row.getByText('Colour pages:').count()) throw new Error('still mixed after choosing B/W');
ok('B/W prints every page B/W again');

await row.locator('label', { hasText: /^Mixed$/ }).click();
await row.getByText('2 colour + 4 B/W pages', { exact: false }).waitFor();
ok('Mixed starts from the suggested pages');

await phone.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('Continue to payment') && !b.disabled), null, { timeout: 30_000 });
await phone.getByRole('button', { name: 'Continue to payment' }).click();
await phone.getByRole('heading', { name: 'How do you want to pay?' }).waitFor();
ok('continues to payment');

if (errors.length) throw new Error(`browser errors: ${errors.join(' | ')}`);
await browser.close();
console.log(`\nAll good. Screenshots in ${OUT}`);
