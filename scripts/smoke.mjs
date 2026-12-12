#!/usr/bin/env node
/**
 * Sprint 1 demo: log in, open the shop page, create an order, upload a 3-page PDF and a photo
 * straight to R2, wait for the worker to count pages, set options and watch the price change.
 *
 *   node scripts/smoke.mjs [apiBase] [shopSlug]
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');
const sharp = require('sharp');

const API = process.argv[2] || 'http://localhost:4000/api';
const SLUG = process.argv[3] || 'sharma-photocopy';
const rs = (p) => `Rs ${(p / 100).toFixed(2).replace(/\.00$/, '')}`;

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message ?? JSON.stringify(json)}`);
  return json;
}

async function upload(orderId, name, type, bytes) {
  const { fileId, uploadUrl, headers } = await call('POST', `/orders/${orderId}/files/upload-url`, { fileName: name, contentType: type, size: bytes.length });
  const put = await fetch(uploadUrl, { method: 'PUT', headers, body: bytes });
  if (!put.ok) throw new Error(`R2 PUT failed: ${put.status} ${await put.text()}`);
  await call('POST', `/orders/${orderId}/files`, { fileId });
  console.log(`  uploaded ${name} (${bytes.length} bytes)`);
  return fileId;
}

async function waitProcessed(orderId) {
  for (let i = 0; i < 60; i++) {
    const order = await call('GET', `/orders/${orderId}`);
    if (order.files.every((f) => f.status !== 'processing' && f.status !== 'uploading')) return order;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Files were not processed within 60 s. Is the worker running?');
}

const login = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
console.log(`1. Logged in as ${login.user.name} (${login.user.role}) of ${login.shop.name}`);

const shop = await call('GET', `/shops/${SLUG}`);
console.log(`2. Shop page: ${shop.name}, ${shop.isOpen ? 'open' : 'closed'}, minimum ${rs(shop.minOrderPaisa)}`);
for (const p of shop.prices) console.log(`     ${p.colorMode} ${p.sides}: ${rs(p.pricePerPagePaisa)}/page`);

const order = await call('POST', '/orders', { shopSlug: SLUG });
console.log(`3. Order created, pickup code ${order.pickupCode}`);

const doc = await PDFDocument.create();
for (let i = 1; i <= 3; i++) doc.addPage([595, 842]).drawText(`Smoke test page ${i}`, { x: 60, y: 760, size: 28 });
const pdf = Buffer.from(await doc.save());
const photo = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: '#C2306B' } }).jpeg().toBuffer();

console.log('4. Uploading to R2 with signed URLs');
const pdfId = await upload(order.id, 'notes.pdf', 'application/pdf', pdf);
const photoId = await upload(order.id, 'photo.jpg', 'image/jpeg', photo);
// Declared as a PDF, but it isn't one: the worker checks the bytes and rejects it.
await upload(order.id, 'fake.pdf', 'application/pdf', Buffer.from('PK\x03\x04 this is a zip'));

let o = await waitProcessed(order.id);
console.log('5. Processed by the worker');
for (const f of o.files) console.log(`     ${f.name}: ${f.status}, ${f.pageCount ?? '-'} pages, ${rs(f.pricePaisa)}${f.error ? ` (${f.error})` : ''}${f.thumbnailUrl ? ', thumbnail ready' : ''}`);
console.log(`   Total ${rs(o.totalPaisa)} (raised to the shop minimum if below it)`);

o = await call('PATCH', `/orders/${order.id}/files/${pdfId}`, { copies: 2, colorMode: 'color', pageRange: '1-2' });
o = await call('PATCH', `/orders/${order.id}/files/${photoId}`, { colorMode: 'color' });
console.log(`6. PDF pages 1-2 x2 in colour + photo in colour: total ${rs(o.totalPaisa)}`);

try {
  await call('PATCH', `/orders/${order.id}/files/${pdfId}`, { pageRange: '2-9' });
} catch (e) {
  console.log(`7. Bad page range is refused: ${e.message.split(': ').slice(1).join(': ')}`);
}
console.log(`\nOrder: ${API}/orders/${order.id}`);
