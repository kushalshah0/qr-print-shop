#!/usr/bin/env node
/**
 * Sprint 4 check of the worker's scheduled jobs:
 *  - expire-orders (every minute): a draft and an unpaid "I've paid" claim past their expiry
 *    become Expired, with an order_events row from "system", and their files leave R2 at once.
 *  - cleanup-files (nightly): run here with the clock moved 25 hours ahead, so every customer
 *    file counts as older than 24 hours. It also deletes stray objects under orders/ that no
 *    order knows about, and leaves the shop's QR images alone.
 *
 *   node --env-file=.env scripts/maintenance-flow.mjs [apiOrigin]
 *
 * Needs the API and worker running. Dev data only: the cleanup step deletes every customer
 * file in the bucket, as the nightly job would a day later.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');
const { prisma, Storage, cleanupFiles } = require('../packages/db/dist');

const API = `${process.argv[2] || 'http://localhost:4000'}/api`;
const storage = new Storage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (m) => console.log(`  ok  ${m}`);

async function call(method, path, body) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
  return json;
}
async function until(fn, label, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function orderWithFile() {
  const order = await call('POST', '/orders', { shopSlug: 'sharma-photocopy' });
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const bytes = Buffer.from(await doc.save());
  const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'expire-me.pdf', contentType: 'application/pdf', size: bytes.length });
  await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
  await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
  await until(async () => (await call('GET', `/orders/${order.id}`)).files.every((f) => f.status === 'processed'), 'file processed', 60_000);
  return { id: order.id, fileId: up.fileId, code: order.pickupCode };
}

console.log('Expiry (worker, every minute)');
const draft = await orderWithFile();
const claimed = await orderWithFile();
await call('POST', `/orders/${claimed.id}/checkout`, { choice: 'qr' });
await call('POST', `/orders/${claimed.id}/claim-paid`);
const claimedRow = await prisma.order.findUnique({ where: { id: claimed.id } });
const ttl = claimedRow.expiresAt.getTime() - Date.now();
assert.ok(ttl > 29 * 60_000 && ttl <= 30 * 60_000, `claim expiry is ${Math.round(ttl / 60_000)} min`);
step(`"I've paid" on ${claimed.code} expires in 30 minutes`);

// Move both clocks into the past instead of waiting 24 hours and 30 minutes.
await prisma.order.updateMany({ where: { id: { in: [draft.id, claimed.id] } }, data: { expiresAt: new Date(Date.now() - 1000) } });
const keysOf = async (fileId) => {
  const f = await prisma.orderFile.findUnique({ where: { id: fileId } });
  return [f.storageKey, f.printKey, f.thumbnailKey].filter(Boolean);
};
const draftKeys = await keysOf(draft.fileId);
for (const o of [draft, claimed]) await until(async () => (await call('GET', `/orders/${o.id}`)).status === 'expired', `${o.code} expired`);
const events = await prisma.orderEvent.findMany({ where: { orderId: { in: [draft.id, claimed.id] }, event: 'expire' } });
assert.deepEqual(events.map((e) => e.actor), ['system', 'system']);
assert.deepEqual(events.map((e) => e.fromStatus).sort(), ['draft', 'payment_claimed']);
await until(async () => (await prisma.orderFile.findUnique({ where: { id: draft.fileId } })).filesDeletedAt, 'expired files deleted', 30_000);
for (const k of draftKeys) assert.equal(await storage.head(k), null, `${k} still in R2`);
await assert.rejects(call('POST', `/orders/${claimed.id}/claim-paid`), /409/);
step(`draft ${draft.code} and claim ${claimed.code} expired by "system"; files gone from R2; a late "I've paid" is refused`);

console.log('Nightly file cleanup (clock moved 25 hours ahead)');
const kept = await orderWithFile();
const orphanKey = `orders/00000000-0000-0000-0000-000000000000/stray/original`;
await storage.put(orphanKey, Buffer.from('%PDF-1.4 stray'), 'application/pdf');
const qr = await prisma.shopQrCode.findFirst({ where: { enabled: true } });
const logs = [];
const result = await cleanupFiles(prisma, storage, (m, x) => logs.push({ m, ...x }), new Date(Date.now() + 25 * 60 * 60 * 1000));
assert.ok(result.files >= 1, 'no files cleaned');
assert.ok(result.orphans >= 1, 'stray object not found');
assert.equal(await storage.head(orphanKey), null);
assert.ok((await prisma.orderFile.findUnique({ where: { id: kept.fileId } })).filesDeletedAt);
for (const k of await keysOf(kept.fileId)) assert.equal(await storage.head(k), null);
assert.ok(qr && (await storage.head(qr.imageKey)), 'the shop QR image was deleted');
step(`${result.files} files and ${result.orphans} stray objects deleted; the shop's QR image kept`);

await prisma.$disconnect();
console.log('\nMaintenance flows passed.');
process.exit(0);
