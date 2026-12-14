#!/usr/bin/env node
/**
 * Mixed colour: a 6-page report with charts on pages 2 and 5. The worker finds them, the
 * customer prints those in colour and the rest B/W, and after payment the B/W pages go to the
 * B/W printer and the colour pages to the colour printer. Colour isn't offered while the
 * shop's PC has no colour printer. Fails loudly on anything unexpected.
 *
 *   node scripts/mixed-colour-flow.mjs [origin]
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createFakeAgent, pairAgent } from './fake-agent.mjs';
const require = createRequire(import.meta.url);
const { PDFDocument, rgb } = require('pdf-lib');
const { prisma } = require('../packages/db/dist');

const ORIGIN = process.argv[2] || 'http://localhost:4000';
const API = `${ORIGIN}/api`;
const SLUG = 'sharma-photocopy';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (m) => console.log(`  ok  ${m}`);

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function until(fn, label, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(300);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function refused(promise, pattern) {
  const e = await promise.then(
    () => null,
    (err) => err,
  );
  assert.ok(e, `expected a refusal matching ${pattern}`);
  assert.equal(e.status, 400, e.message);
  assert.match(String(e.body.message), pattern);
  return String(e.body.message);
}

const { accessToken: shop } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const settings = await call('GET', '/shop/settings', undefined, shop);
const rate = (c) => settings.prices.find((p) => p.colorMode === c && p.sides === 'single').pricePerPagePaisa;

console.log('Customer');
const order = await call('POST', '/orders', { shopSlug: SLUG });
const doc = await PDFDocument.create();
for (let i = 1; i <= 6; i++) {
  const page = doc.addPage([595, 842]);
  page.drawText(`Project report, page ${i}`, { x: 60, y: 780, size: 18 });
  if (i === 2 || i === 5) page.drawRectangle({ x: 80, y: 300, width: 400, height: 300, color: rgb(0.85, 0.2, 0.2) });
}
const pdf = Buffer.from(await doc.save());
const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'report.pdf', contentType: 'application/pdf', size: pdf.length });
assert.ok((await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: pdf })).ok);
await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
let file = await until(async () => (await call('GET', `/orders/${order.id}`)).files.find((f) => f.status === 'processed'), 'file processed');
assert.equal(file.detectedColorPages, '2,5');
step(`worker found colour on pages ${file.detectedColorPages}`);

const patch = (body) => call('PATCH', `/orders/${order.id}/files/${up.fileId}`, body);
let view = await patch({ colorPages: file.detectedColorPages });
file = view.files[0];
assert.equal(file.colorMode, 'bw');
assert.equal(file.pricePaisa, 2 * rate('color') + 4 * rate('bw'));
step(`mixed: 2 colour + 4 B/W = Rs ${file.pricePaisa / 100}`);

step(`all colour refused: ${await refused(patch({ colorPages: '1-6' }), /Choose Colour instead/)}`);
step(`out of range refused: ${await refused(patch({ colorPages: '9' }), /page/i)}`);

console.log('Shop PC without a colour printer');
const paired = await pairAgent(ORIGIN, (await call('POST', '/shop/agents/pair', null, shop)).code, 'Mixed colour PC');
const agent = createFakeAgent({ origin: ORIGIN, token: paired.token, printMs: 300, log: () => undefined });
await agent.waitConnected();
try {
  await until(async () => (await call('GET', '/shop/agents', null, shop)).some((a) => a.id === paired.agentId && a.printers.length === 2), 'agent printers');
  await call('PATCH', `/shop/agents/${paired.agentId}/printers`, { roles: { 'Epson EcoTank L3250': 'off' } }, shop);
  assert.equal((await call('GET', `/shops/${SLUG}`)).colourPrinter, 'none');
  assert.equal((await call('GET', `/orders/${order.id}`)).colourPrinter, 'none');
  step(`colour refused: ${await refused(patch({ colorMode: 'color' }), /no colour printer/)}`);
  await call('PATCH', `/shop/agents/${paired.agentId}/printers`, { roles: { 'Epson EcoTank L3250': 'color' } }, shop);
  assert.equal((await call('GET', `/shops/${SLUG}`)).colourPrinter, 'ok');
  step('colour offered again once the Epson takes colour');

  console.log('Printing in two parts');
  await call('POST', `/orders/${order.id}/checkout`, { choice: 'counter' });
  const queued = (await call('GET', '/shop/queue', null, shop)).find((o) => o.id === order.id);
  assert.deepEqual(
    queued.files.map((f) => [f.mixed, f.split, f.pages]),
    [[true, false, 6]],
  );
  await call('POST', `/shop/orders/${order.id}/confirm-payment`, null, shop);
  await until(async () => (await call('GET', `/orders/${order.id}`)).status === 'ready', 'order ready');

  const jobs = agent.state.printed.filter((p) => p.job.orderId === order.id).map((p) => ({ printer: p.printer, pages: p.job.pages, colour: p.job.colorMode }));
  jobs.sort((a, b) => a.printer.localeCompare(b.printer));
  assert.deepEqual(jobs, [
    { printer: 'Epson EcoTank L3250', pages: '2,5', colour: 'color' },
    { printer: 'HP LaserJet M111w', pages: '1,3-4,6', colour: 'bw' },
  ]);
  for (const p of agent.state.printed.filter((p) => p.job.orderId === order.id)) step(`${p.printer}: -print-settings "${p.settings}"`);

  const after = await call('GET', `/orders/${order.id}`);
  assert.equal(after.files.length, 1);
  assert.equal(after.totalPaisa, file.pricePaisa);
  const board = (await call('GET', '/shop/queue', null, shop)).find((o) => o.id === order.id);
  assert.deepEqual(
    board.files.map((f) => [f.name, f.colorMode, f.pages]),
    [
      ['report.pdf', 'bw', 4],
      ['report.pdf (colour pages)', 'color', 2],
    ],
  );
  step('customer sees one file at the price agreed; the board shows the B/W and colour stacks');

  const rows = await until(async () => {
    const r = await prisma.orderFile.findMany({ where: { orderId: order.id } });
    return r.every((x) => x.filesDeletedAt) ? r : null;
  }, 'files deleted');
  assert.equal(rows.length, 2);
  step('upload deleted once both parts printed');
} finally {
  agent.stop();
  await call('DELETE', `/shop/agents/${paired.agentId}`, null, shop).catch(() => undefined);
  await prisma.$disconnect();
}
console.log('Mixed colour flow passed');
process.exit(0);
