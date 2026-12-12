#!/usr/bin/env node
/**
 * Sprint 3 check, server side of the print agent, using the fake agent:
 * pairing, live job push, "nothing prints before the shop confirms", files deleted from R2
 * after printing, failure + same-day reprint from the PC's copy, catch-up after going offline,
 * repeated status updates, and removing a PC.
 *
 *   node --env-file=.env scripts/agent-flow.mjs [apiOrigin]
 *
 * Needs the API and worker running. .env is read to check R2 directly.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createFakeAgent, pairAgent } from './fake-agent.mjs';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');
const { io } = require('socket.io-client');
const { prisma, Storage } = require('../packages/db/dist');

const ORIGIN = process.argv[2] || 'http://localhost:4000';
const API = `${ORIGIN}/api`;
const SLUG = 'sharma-photocopy';
const storage = new Storage();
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
  if (process.env.DEBUG) for (const [n, a] of Object.entries(globalThis.debugAgents ?? {})) console.log(n, JSON.stringify({ outbox: a.state.outbox, active: [...a.state.active], connected: a.state.connected }));
  throw new Error(`Timed out waiting for ${label}`);
}

async function newOrder(pages, choice, { color = false } = {}) {
  const order = await call('POST', '/orders', { shopSlug: SLUG });
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  const bytes = Buffer.from(await doc.save());
  const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: `doc-${pages}p.pdf`, contentType: 'application/pdf', size: bytes.length });
  await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
  await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
  await until(async () => (await call('GET', `/orders/${order.id}`)).files.every((f) => f.status === 'processed'), 'file processed');
  if (color) await call('PATCH', `/orders/${order.id}/files/${up.fileId}`, { colorMode: 'color' });
  await call('POST', `/orders/${order.id}/checkout`, { choice });
  return { id: order.id, fileId: up.fileId, code: order.pickupCode };
}
const status = async (id) => (await call('GET', `/orders/${id}`)).status;

const { accessToken: shop } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const dash = io(`${ORIGIN}/dashboard`, { auth: { token: shop }, transports: ['websocket'] });
let agentsSeen = [];
dash.on('agents', (list) => (agentsSeen = list));
await new Promise((r) => dash.on('connect', r));

console.log('Pairing');
await assert.rejects(pairAgent(ORIGIN, '000000'), /wrong or has expired/);
const { code, expiresAt } = await call('POST', '/shop/agents/pair', null, shop);
assert.match(code, /^\d{6}$/);
const paired = await pairAgent(ORIGIN, code);
await assert.rejects(pairAgent(ORIGIN, code), /wrong or has expired/);
step(`"Add PC" code ${code} (valid until ${new Date(expiresAt).toLocaleTimeString()}) paired once, then refused`);

const agent = createFakeAgent({ origin: ORIGIN, token: paired.token, printMs: 500, log: () => undefined });
await agent.waitConnected();
await until(() => agentsSeen.some((a) => a.id === paired.agentId && a.online && a.printers.length === 2), 'dashboard agent online');
const shopView = await call('GET', `/shops/${SLUG}`);
assert.equal(shopView.printerOnline, true);
step('agent online on the dashboard with 2 printers; shop page says the printer is online');

console.log('Pay first: nothing prints before the shop confirms');
const a = await newOrder(3, 'qr');
await call('POST', `/orders/${a.id}/claim-paid`);
await sleep(2500);
assert.ok(!agent.state.received.some((j) => j.orderId === a.id), 'agent got a job before confirmation');
step(`order ${a.code}: claimed but not confirmed, the agent received nothing`);
await call('POST', `/shop/orders/${a.id}/confirm-payment`, null, shop);
await until(async () => (await status(a.id)) === 'ready', 'ready');
const pushed = agent.state.received.find((j) => j.orderId === a.id);
assert.equal(pushed.via, 'socket');
const printed = agent.state.printed.find((p) => p.job.orderId === a.id);
step(`confirmed -> pushed live -> printed on "${printed.printer}" with "${printed.settings}" -> order Ready`);

// Deleted just after the PC's "done" is answered.
const fileRow = await until(async () => {
  const row = await prisma.orderFile.findUnique({ where: { id: a.fileId } });
  return row.filesDeletedAt ? row : null;
}, 'file deleted from R2');
assert.equal(await storage.head(fileRow.storageKey), null);
assert.equal(await storage.head(fileRow.thumbnailKey), null);
assert.equal(fileRow.pageCount, 3);
const events = await prisma.printEvent.findMany({ where: { orderFileId: a.fileId }, orderBy: { createdAt: 'asc' } });
assert.deepEqual(events.map((e) => e.event), ['sent', 'printing', 'done']);
step('file and thumbnail deleted from R2; page count kept; print_events sent > printing > done');

const again = await call('POST', `/agent/jobs/${a.fileId}/status`, { event: 'done' }, paired.token);
assert.equal(again.ignored, true);
await assert.rejects(call('GET', `/agent/jobs/${a.fileId}/file`, null, paired.token), /409|410/);
step('a repeated "done" is ignored; the deleted file is no longer downloadable');

console.log('Printer jam, then same-day reprint from the PC copy');
agent.failNextJobs(1);
const b = await newOrder(2, 'pickup');
await until(async () => (await status(b.id)) === 'failed', 'failed');
const card = (await call('GET', '/shop/queue', null, shop)).find((o) => o.id === b.id);
assert.equal(card.files[0].status, 'failed');
assert.match(card.files[0].error, /Paper jam/);
step(`order ${b.code} (pay at pickup) failed: "${card.files[0].error}" shown on the card`);
await call('POST', `/shop/files/${b.fileId}/reprint`, null, shop);
await until(async () => (await status(b.id)) === 'ready', 'ready after reprint');
step('Reprint -> printed again -> Ready');
await until(async () => (await prisma.orderFile.findUnique({ where: { id: b.fileId } })).filesDeletedAt, 'server copy deleted');
await call('POST', `/shop/files/${b.fileId}/reprint`, null, shop);
await until(async () => (await status(b.id)) === 'ready' && agent.state.printed.filter((p) => p.job.id === b.fileId).length === 2, 'second reprint');
const last = agent.state.received.filter((j) => j.id === b.fileId).at(-1);
assert.equal(last.fileAvailable, false);
step('reprint after the server deleted the file -> printed from the copy saved on the PC');

console.log('Shop internet drops');
agent.goOffline();
await sleep(500);
const c = await newOrder(1, 'pickup');
await sleep(1500);
assert.ok(!agent.state.received.some((j) => j.orderId === c.id));
agent.goOnline();
await until(async () => (await status(c.id)) === 'ready', 'ready after reconnect');
// Delivered after reconnecting, by push or by the /jobs/pending catch-up (whichever is first), and printed once.
assert.equal(agent.state.printed.filter((p) => p.job.orderId === c.id).length, 1);
step(`order ${c.code} released while offline -> caught up on reconnect -> Ready`);

console.log('Mark failed by the shop, then refund and close');
await call('POST', `/shop/files/${c.fileId}/fail`, { message: 'Toner streaks' }, shop);
assert.equal(await status(c.id), 'failed');
await call('POST', `/shop/orders/${c.id}/close`, null, shop);
assert.equal(await status(c.id), 'completed');
step('ready order marked failed ("Toner streaks"), then refunded and closed');

console.log('Remove the PC');
await call('DELETE', `/shop/agents/${paired.agentId}`, null, shop);
await assert.rejects(call('GET', '/agent/jobs/pending', null, paired.token), /401/);
await until(() => agentsSeen.every((a) => a.id !== paired.agentId), 'agent gone from dashboard');
step('removed PC: token refused, gone from the dashboard');

agent.stop();

console.log('Two PCs, several printers');
// PC 1: a B/W laser and a colour inkjet. PC 2: two B/W lasers, set up as B/W from the dashboard.
const pc1 = await pairAgent(ORIGIN, (await call('POST', '/shop/agents/pair', null, shop)).code, 'Front PC');
const pc2 = await pairAgent(ORIGIN, (await call('POST', '/shop/agents/pair', null, shop)).code, 'Back room PC');
const one = createFakeAgent({
  origin: ORIGIN, token: pc1.token, printMs: 400, log: process.env.DEBUG ? (m) => console.log('[pc1]', m) : () => undefined, spool: '/tmp/qrprint-fake-pc1',
  printers: [{ name: 'HP LaserJet', isDefault: true, supportsColor: false }, { name: 'Epson EcoTank', supportsColor: true }],
  settings: { bwPrinter: 'HP LaserJet', colorPrinter: 'Epson EcoTank', autoPrint: true },
});
const two = createFakeAgent({
  origin: ORIGIN, token: pc2.token, printMs: 400, log: process.env.DEBUG ? (m) => console.log('[pc2]', m) : () => undefined, spool: '/tmp/qrprint-fake-pc2',
  printers: [{ name: 'Canon LBP', isDefault: true, supportsColor: false, supportsDuplex: true }, { name: 'Brother HL', supportsColor: false }],
  settings: {},
});
globalThis.debugAgents = { one, two };
await Promise.all([one.waitConnected(), two.waitConnected()]);
await until(() => agentsSeen.filter((a) => a.online && a.printers.length === 2).length === 2, 'both PCs online with printers');
const roles = await call('PATCH', `/shop/agents/${pc2.agentId}/printers`, { roles: { 'Canon LBP': 'bw', 'Brother HL': 'bw' } }, shop);
assert.deepEqual(roles.find((a) => a.id === pc2.agentId).roles, { 'Canon LBP': 'bw', 'Brother HL': 'bw' });
step('two PCs paired; PC 2 has two B/W printers, its roles set from the dashboard');

const printedAll = () => [...one.state.printed.map((p) => ({ ...p, pc: 1 })), ...two.state.printed.map((p) => ({ ...p, pc: 2 }))];
const bwOrders = await Promise.all([1, 2, 3, 4, 5, 6].map(() => newOrder(1, 'pickup')));
const colorOrder = await newOrder(1, 'pickup', { color: true });
const batch = [...bwOrders, colorOrder];
await until(async () => (await Promise.all(batch.map((o) => status(o.id)))).every((s) => s === 'ready'), 'batch printed', 180_000);
for (const o of batch) assert.equal(printedAll().filter((p) => p.job.orderId === o.id).length, 1, `order ${o.code} printed once`);
assert.equal(printedAll().find((p) => p.job.orderId === colorOrder.id).printer, 'Epson EcoTank');
const bwPrinters = new Set(printedAll().filter((p) => bwOrders.some((o) => o.id === p.job.orderId)).map((p) => p.printer));
assert.ok(!bwPrinters.has('Epson EcoTank'), 'a B/W job went to the colour printer');
assert.ok(bwPrinters.size >= 3, `B/W jobs only used ${[...bwPrinters]}`);
assert.equal(one.state.skipped.length + two.state.skipped.length, 0);
step(`7 orders: each printed exactly once; colour on Epson; B/W spread over ${[...bwPrinters].join(', ')}`);

await call('PATCH', `/shop/agents/${pc1.agentId}/printers`, { roles: { 'HP LaserJet': 'off' } }, shop);
const offTest = await Promise.all([1, 2, 3].map(() => newOrder(1, 'pickup')));
await until(async () => (await Promise.all(offTest.map((o) => status(o.id)))).every((s) => s === 'ready'), 'printed with HP off', 120_000);
assert.ok(printedAll().filter((p) => offTest.some((o) => o.id === p.job.orderId)).every((p) => p.printer !== 'HP LaserJet'));
step('HP LaserJet turned off on the dashboard: new jobs skip it');

// "Reprint on...": an order PC 2 printed, again on PC 2's other printer, from PC 2's saved copy.
const target = bwOrders.find((o) => printedAll().find((p) => p.job.orderId === o.id)?.pc === 2);
const firstPrinter = printedAll().find((p) => p.job.orderId === target.id).printer;
const otherPrinter = firstPrinter === 'Canon LBP' ? 'Brother HL' : 'Canon LBP';
await until(async () => (await prisma.orderFile.findUnique({ where: { id: target.fileId } })).filesDeletedAt, 'server copy deleted');
await call('POST', `/shop/files/${target.fileId}/reprint`, { agentId: pc2.agentId, printer: otherPrinter }, shop);
await until(() => two.state.printed.some((p) => p.job.id === target.fileId && p.printer === otherPrinter), `reprint on ${otherPrinter}`, 60_000);
await until(async () => (await status(target.id)) === 'ready', 'ready after chosen reprint', 60_000);
step(`"Reprint on ${otherPrinter}" (first printed on ${firstPrinter}) printed there from PC 2's saved copy`);
await assert.rejects(call('POST', `/shop/files/${target.fileId}/reprint`, { agentId: pc1.agentId, printer: 'Epson EcoTank' }, shop), /409/);
step('"Reprint on" a printer of the other PC is refused: the server copy is gone and only PC 2 has the file');

await call('PATCH', `/shop/agents/${pc1.agentId}/printers`, { roles: { 'HP LaserJet': 'bw' } }, shop);
two.stop(); // the back room PC crashes
await sleep(500);
const afterCrash = await newOrder(1, 'pickup');
await until(async () => (await status(afterCrash.id)) === 'ready', 'printed after PC 2 crashed', 60_000);
assert.equal(printedAll().find((p) => p.job.orderId === afterCrash.id).pc, 1);
step(`PC 2 crashed: order ${afterCrash.code} went straight to PC 1, no 90 s wait`);

one.stop();
for (const pc of [pc1, pc2]) await call('DELETE', `/shop/agents/${pc.agentId}`, null, shop);
dash.close();
await prisma.$disconnect();
console.log('\nAll agent flows passed.');
process.exit(0);
