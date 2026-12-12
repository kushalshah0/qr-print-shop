#!/usr/bin/env node
/**
 * Sprint 2 browser walk-through in Brave (or any Chromium via BROWSER_PATH):
 * a 360 px phone uploads a PDF and a photo, sets options, pays by the shop's QR and taps
 * "I've paid"; the shop dashboard confirms; the dev "Simulate print" finishes the job and
 * the phone's slip turns to Ready. Saves screenshots and measures the shop page weight.
 *
 *   node scripts/e2e-browser.mjs [webOrigin] [screenshotDir] [--api-upload]
 *
 * HEADED=1 opens visible Brave windows and slows each step down (SLOW_MO=ms, default 400)
 * so you can watch; the windows stay open for 15 s at the end.
 *
 * --api-upload puts the files into R2 from Node instead of the browser, for when the
 * bucket's CORS rule is not set up yet. Everything after the upload still runs in the browser.
 *
 * --fake-agent pairs a fake shop PC (scripts/fake-agent.mjs) that prints the order the real
 * way, instead of the dev-only "Simulate print" button: use it against production
 * (API_URL=https://<domain>), where dev routes and dev tools are off. The PC is removed at the end.
 */
import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const sharp = require('sharp');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const API_UPLOAD = process.argv.includes('--api-upload');
const FAKE_AGENT = process.argv.includes('--fake-agent');
const WEB = args[0] || 'http://localhost:3000';
const OUT = args[1] || '/tmp/qrp/shots';
const API = (process.env.API_URL || 'http://localhost:4000') + '/api';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
mkdirSync(OUT, { recursive: true });

// Fixtures: a 4-page PDF and a phone photo.
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 4; i++) doc.addPage([595, 842]).drawText(`Lab report, page ${i}`, { x: 60, y: 760, size: 26, font });
const pdfPath = join(OUT, 'lab-report.pdf');
await writeFile(pdfPath, await doc.save());
const photoPath = join(OUT, 'citizenship-front.jpg');
await writeFile(photoPath, await sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#d9e3e8' } }).jpeg().toBuffer());

const HEADED = process.env.HEADED === '1';
const browser = await chromium.launch({
  executablePath: BROWSER,
  headless: !HEADED,
  slowMo: HEADED ? Number(process.env.SLOW_MO || 400) : 0,
  // Side by side: phone on the left, dashboard on the right.
  args: HEADED ? ['--window-position=0,0'] : [],
});
const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const c = await phone.newPage();
const s = await desk.newPage();
const errors = [];
for (const [name, p] of [['phone', c], ['dashboard', s]]) {
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  // The 400 is expected: the test types a page range past the end of the file on purpose.
  p.on('console', (m) => m.type() === 'error' && !m.text().includes('status of 400') && errors.push(`${name} console: ${m.text()}`));
}
const onFail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await c.screenshot({ path: join(OUT, 'failure-phone.png'), fullPage: true }).catch(() => undefined);
  await s.screenshot({ path: join(OUT, 'failure-dashboard.png'), fullPage: true }).catch(() => undefined);
  if (errors.length) console.error(errors.join('\n'));
  await browser.close();
  try {
    await fake?.remove(); // the fake PC, if one was paired before the failure
  } catch {
    /* not paired yet */
  }
  process.exit(1);
};
process.on('unhandledRejection', onFail);
process.on('uncaughtException', onFail);
const shot = (p, name) => p.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
const ok = (msg) => console.log(`  ok  ${msg}`);

// A fake shop PC that prints for real (through the server's dispatch), for production runs.
let fake = null;
if (FAKE_AGENT) {
  const { pairAgent, createFakeAgent } = await import('./fake-agent.mjs');
  const origin = API.replace(/\/api$/, '');
  const post = async (path, token, body) => {
    const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) });
    const json = await res.json();
    if (!res.ok) throw new Error(`${path}: ${json.message}`);
    return json;
  };
  const { accessToken } = await post('/auth/login', null, { phone: '9800000000', password: 'print1234' });
  const { code } = await post('/shop/agents/pair', accessToken);
  const paired = await pairAgent(origin, code, 'Test PC (e2e)');
  const agent = createFakeAgent({ origin, token: paired.token, printMs: 1500, log: () => undefined });
  fake = {
    agent,
    remove: async () => {
      agent.stop();
      await fetch(`${API}/shop/agents/${paired.agentId}`, { method: 'DELETE', headers: { authorization: `Bearer ${accessToken}` } });
    },
  };
  ok('fake shop PC paired and online');
}

// Shop logs in.
await s.goto(`${WEB}/dashboard`);
await s.waitForURL('**/dashboard/login');
await s.getByLabel('Phone number').fill('9800000000');
await s.getByLabel('Password').fill('print1234');
await s.getByRole('button', { name: 'Log in' }).click();
await s.getByText('Live', { exact: true }).waitFor();
ok('shop logged in, dashboard live');

// 1. Shop page, and its weight.
await c.goto(`${WEB}/s/sharma-photocopy`);
await c.getByRole('heading', { name: 'Sharma Photocopy' }).waitFor();
await c.waitForLoadState('networkidle');
const weight = await c.evaluate(() => {
  const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
  return entries.reduce((sum, e) => sum + (e.transferSize || 0), 0);
});
await shot(c, '1-shop');
ok(`shop page (${Math.round(weight / 1024)} KB transferred)`);

// 2. Upload.
if (API_UPLOAD) {
  const { readFile } = await import('node:fs/promises');
  const post = (path, body) =>
    fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const order = await post('/orders', { shopSlug: 'sharma-photocopy' });
  for (const [path, name, type] of [[pdfPath, 'lab-report.pdf', 'application/pdf'], [photoPath, 'citizenship-front.jpg', 'image/jpeg']]) {
    const bytes = await readFile(path);
    const slot = await post(`/orders/${order.id}/files/upload-url`, { fileName: name, contentType: type, size: bytes.length });
    const put = await fetch(slot.uploadUrl, { method: 'PUT', headers: slot.headers, body: bytes });
    if (!put.ok) throw new Error(`R2 PUT ${put.status}`);
    await post(`/orders/${order.id}/files`, { fileId: slot.fileId });
  }
  await c.goto(`${WEB}/s/sharma-photocopy/o/${order.id}`);
  ok('files uploaded from Node (--api-upload)');
} else {
  await c.locator('input[type=file]').setInputFiles([pdfPath, photoPath]);
  await c.waitForURL('**/o/**');
}
await c.getByText('lab-report.pdf').waitFor();
await shot(c, '2-uploading');
const cont = c.getByRole('button', { name: 'Continue to payment' });
await c.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('Continue to payment') && !b.disabled), null, { timeout: 60_000 });
ok('both files uploaded and checked');

// 3. Options: 2 copies of pages 1-3 in colour.
// Scoped to the PDF's row: the two uploads can finish in either order.
const pdfRow = c.locator('li', { hasText: 'lab-report.pdf' });
await pdfRow.getByRole('button', { name: 'One copy more' }).click();
await pdfRow.locator('label', { hasText: /^Colour$/ }).click();
await c.getByRole('button', { name: 'Choose pages' }).click();
await c.getByPlaceholder('For example 1-3, 5').fill('1-9');
await c.getByRole('button', { name: 'Use these pages' }).click();
await c.getByRole('alert').filter({ hasText: 'goes past the end' }).waitFor();
await shot(c, '3a-page-range-error');
await c.getByPlaceholder('For example 1-3, 5').fill('1-3');
await c.getByRole('button', { name: 'Use these pages' }).click();
await c.getByText('pages 1-3').waitFor();
// 3 pages x 2 copies x Rs 10 colour + photo Rs 2 B/W = Rs 62
await c.locator('#order-total', { hasText: 'Rs 62' }).waitFor({ timeout: 10_000 });
await shot(c, '3-options');
const total = await c.locator('#order-total').textContent();
ok(`options set, page range error shown, total ${total}`);

// 4. Pay by QR.
await cont.click();
await c.getByRole('heading', { name: 'How do you want to pay?' }).waitFor();
await shot(c, '4a-pay-choice');
await c.getByRole('button', { name: /Pay by QR/ }).click();
await c.getByRole('button', { name: "I've paid" }).waitFor();
await c.locator('img[alt*="payment QR"]').waitFor();
await shot(c, '4b-pay-qr');
const code = (await c.locator('strong.figures').textContent()).trim();
await c.getByRole('button', { name: "I've paid" }).click();
await c.getByText('The shop is checking your payment').waitFor();
await shot(c, '5a-status-claimed');
ok(`order ${code}: QR shown, "I've paid" sent`);

// Shop sees the claim and confirms.
const card = s.locator('li', { hasText: `${code} says` });
await card.waitFor();
await shot(s, '6a-dashboard-claim');
await card.getByRole('button', { name: 'Confirm payment' }).click();
await c.getByText(/In the queue/).waitFor();
ok('dashboard confirmed; phone shows the queue');

// Printing: the fake shop PC gets the job by itself; in dev without one, simulate it.
if (!fake) await s.locator('li', { hasText: code }).getByRole('button', { name: 'Simulate print' }).click();
await c.getByText('Printing now').waitFor();
await c.getByText('Ready at the counter').waitFor({ timeout: 20_000 });
await c.waitForTimeout(800);
await shot(c, '5b-status-ready');
await shot(s, '6b-dashboard-ready');
ok('phone slip turned to Ready');

await s.locator('li', { hasText: code }).getByRole('button', { name: 'Done' }).click();
await c.getByText('Collected. Thank you').waitFor();
ok('handed over');

// Phone layout of the dashboard.
const sp = await phone.newPage();
await sp.goto(`${WEB}/dashboard/login`);
await sp.getByLabel('Phone number').fill('9800000000');
await sp.getByLabel('Password').fill('print1234');
await sp.getByRole('button', { name: 'Log in' }).click();
await sp.getByRole('tab', { name: /Check payment/ }).waitFor();
await sp.getByRole('tab', { name: /Printing/ }).click();
await sp.locator('#col-printing li, #col-printing p').first().waitFor();
await shot(sp, '7-dashboard-phone');

if (HEADED) await new Promise((r) => setTimeout(r, 15_000));
await browser.close();
if (fake) {
  await fake.remove();
  ok('fake shop PC removed');
}
if (errors.length) {
  console.log('\nBrowser errors:\n' + errors.map((e) => `  ${e}`).join('\n'));
  process.exit(1);
}
console.log(`\nAll steps passed. Screenshots in ${OUT}`);
