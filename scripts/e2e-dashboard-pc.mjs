#!/usr/bin/env node
/**
 * Sprint 3 dashboard check in Brave: the shop adds a PC from the dashboard (the fake agent
 * types the code), a pay-at-pickup order prints by itself, a jam shows on the card, the shop
 * presses Reprint, and the order reaches To collect. Then the PC is removed from the dialog.
 *
 *   node scripts/e2e-dashboard-pc.mjs [webOrigin] [screenshotDir]      (HEADED=1 to watch)
 *
 * Needs the API, worker and web running (scripts/dev-up.sh).
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createFakeAgent, pairAgent } from './fake-agent.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { PDFDocument } = require('pdf-lib');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const ORIGIN = process.env.API_URL || 'http://localhost:4000';
const API = `${ORIGIN}/api`;
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

async function call(method, path, body) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
  return json;
}

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 300) : 0 });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('dialog', (d) => d.accept());
const shot = (name) => page.screenshot({ path: join(OUT, `${name}.png`) });
let agent;
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await page.screenshot({ path: join(OUT, 'failure-dashboard-pc.png'), fullPage: true }).catch(() => undefined);
  if (errors.length) console.error(errors.join('\n'));
  agent?.stop?.();
  await browser.close();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

await page.goto(`${WEB}/dashboard/login`);
await page.getByLabel('Phone number').fill('9800000000');
await page.getByLabel('Password').fill('print1234');
await page.getByRole('button', { name: 'Log in' }).click();
await page.getByText('Live', { exact: true }).waitFor();

// Add PC: open the dialog, make a code, pair the fake agent with it.
await page.locator('header').getByRole('button', { name: /Add PC|PC online|PC offline|Check printers/ }).click();
const dialog = page.getByRole('dialog');
// A shop with no PC gets a code as soon as the dialog opens; otherwise press Add PC.
const codeEl = dialog.locator('[aria-live="polite"]').first();
const addBtn = dialog.getByRole('button', { name: 'Add PC', exact: true });
await page.waitForFunction(() => {
  const d = document.querySelector('dialog[open]');
  return d && !d.querySelector('[aria-busy="true"]');
});
if (!(await codeEl.isVisible())) await addBtn.click();
await codeEl.waitFor();
const shown = (await codeEl.innerText()).replace(/\s/g, '');
if (!/^\d{6}$/.test(shown)) throw new Error(`no pairing code shown (got "${shown}")`);
await shot('8a-add-pc-code');
const paired = await pairAgent(ORIGIN, shown, 'Front counter PC').catch((e) => { throw new Error(`pairing with "${shown}" refused: ${e.message}`); });
agent = createFakeAgent({ origin: ORIGIN, token: paired.token, printMs: 1200, log: () => undefined });
await dialog.getByText('Front counter PC is paired.').waitFor({ timeout: 15_000 });
await dialog.getByText('HP LaserJet M111w').first().waitFor({ timeout: 15_000 });
await shot('8b-add-pc-paired');
await dialog.getByRole('button', { name: 'Close' }).click();
await page.locator('header').getByRole('button', { name: 'PC online' }).waitFor();
ok(`PC paired from the dashboard with code ${shown}; header shows "PC online"`);

/** A pay-at-pickup order goes straight to the queue; the agent is set to jam it. Returns its card once it shows the error. */
async function jammedOrder() {
  const order = await call('POST', '/orders', { shopSlug: 'sharma-photocopy' });
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([595, 842]);
  const bytes = Buffer.from(await pdf.save());
  const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'notes.pdf', contentType: 'application/pdf', size: bytes.length });
  await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
  await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
  for (let i = 0; i < 100 && !(await call('GET', `/orders/${order.id}`)).files.every((f) => f.status === 'processed'); i++) await new Promise((r) => setTimeout(r, 300));
  await call('POST', `/orders/${order.id}/checkout`, { choice: 'pickup' });
  const card = page.locator('section li.relative', { hasText: order.pickupCode });
  await card.getByText(/^Failed: /).waitFor({ timeout: 30_000 });
  card.pickupCode = order.pickupCode;
  return card;
}

agent.failNextJobs(1);
const card = await jammedOrder();
const order = { pickupCode: card.pickupCode };
await shot('8c-card-jammed');
ok(`order ${order.pickupCode} jammed; the card shows the printer's error`);

await card.getByRole('button', { name: 'Reprint' }).click();
await page.locator('#col-to_collect li.relative', { hasText: order.pickupCode }).waitFor({ timeout: 30_000 });
await shot('8d-card-reprinted');
ok('Reprint pressed; printed again and moved to To collect (pay at pickup)');

// A second jam the shop gives up on: Refund and close takes it off the board.
agent.failNextJobs(1);
const second = await jammedOrder();
await second.getByRole('button', { name: 'Refund and close' }).click();
await second.waitFor({ state: 'detached', timeout: 15_000 });
ok('second jam closed with "Refund and close"; card left the board');

// "Reprint on…": the reprinted order, again, on the colour printer this time.
const done = page.locator('#col-to_collect li.relative', { hasText: order.pickupCode });
await done.getByRole('combobox', { name: `Reprint ${order.pickupCode} on a chosen printer` }).selectOption({ label: 'Epson EcoTank L3250' });
for (let i = 0; i < 100 && !agent.state.printed.some((p) => p.job.pickupCode === order.pickupCode && p.printer === 'Epson EcoTank L3250'); i++) await new Promise((r) => setTimeout(r, 300));
if (!agent.state.printed.some((p) => p.job.pickupCode === order.pickupCode && p.printer === 'Epson EcoTank L3250')) throw new Error('"Reprint on Epson" did not print there');
ok('"Reprint on…" Epson EcoTank L3250: printed there');

// Printer roles: with the laser "Not used" no printer takes B/W, and the chip asks to check.
await page.locator('header').getByRole('button', { name: 'PC online' }).click();
await dialog.locator('li', { hasText: 'Front counter PC' }).first().getByRole('combobox', { name: 'What HP LaserJet M111w prints' }).selectOption('off');
await dialog.getByText(/No online printer takes B\/W jobs/).waitFor();
await shot('8e-printer-roles-gap');
await dialog.getByRole('button', { name: 'Close' }).click();
await page.locator('header').getByRole('button', { name: 'Check printers' }).waitFor();
await page.locator('header').getByRole('button', { name: 'Check printers' }).click();
await dialog.locator('li', { hasText: 'Front counter PC' }).first().getByRole('combobox', { name: 'What HP LaserJet M111w prints' }).selectOption('bw');
await dialog.getByText(/No online printer takes/).waitFor({ state: 'detached' });
await dialog.getByRole('button', { name: 'Close' }).click();
await page.locator('header').getByRole('button', { name: 'PC online' }).waitFor();
ok('laser set to "Not used": "Check printers" warning; set back to B/W only: "PC online"');

// Remove the PC.
await page.locator('header').getByRole('button', { name: 'PC online' }).click();
// Earlier interrupted runs may have left PCs with the same name; remove them all.
const mine = dialog.locator('li', { hasText: 'Front counter PC' });
for (let n = await mine.count(); n > 0; n--) {
  await mine.first().getByRole('button', { name: 'Remove' }).click();
  await page.waitForFunction(([want]) => [...document.querySelectorAll('dialog li')].filter((li) => li.textContent.includes('Front counter PC')).length === want, [n - 1], { timeout: 15_000 });
}
ok('PC removed from the dialog');

agent.stop?.();
await browser.close();
if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`);
console.log(`\nDashboard PC flow passed. Screenshots in ${OUT}`);
process.exit(0);
