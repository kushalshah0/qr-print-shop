#!/usr/bin/env node
/**
 * Sprint 2 API flow check: shop QR (with a rejected claim), pay at pickup, and cash at the
 * counter, end to end, while listening to the customer SSE stream and the dashboard socket.
 * Needs the API with ENABLE_DEV_ROUTES=true and the worker.
 *
 *   node scripts/flow.mjs [apiOrigin]
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');
const { io } = require('socket.io-client');

const ORIGIN = process.argv[2] || 'http://localhost:4000';
const API = `${ORIGIN}/api`;
const SLUG = 'sharma-photocopy';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

/** Minimal SSE reader: keeps the latest "order" event. */
function watch(orderId) {
  const state = { last: null, statuses: [] };
  const ctrl = new AbortController();
  (async () => {
    const res = await fetch(`${API}/orders/${orderId}/events`, { signal: ctrl.signal });
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const type = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (type === 'order' && data) {
          state.last = JSON.parse(data);
          if (state.statuses.at(-1) !== state.last.status) state.statuses.push(state.last.status);
        }
      }
    }
  })().catch(() => undefined);
  state.until = async (pred, label, ms = 20_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (state.last && pred(state.last)) return state.last;
      await sleep(200);
    }
    throw new Error(`Timed out waiting for ${label}; last status ${state.last?.status}`);
  };
  state.close = () => ctrl.abort();
  return state;
}

async function newOrder(pages) {
  const order = await call('POST', '/orders', { shopSlug: SLUG });
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  const bytes = Buffer.from(await doc.save());
  const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'form.pdf', contentType: 'application/pdf', size: bytes.length });
  const put = await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
  assert.ok(put.ok, `R2 upload failed ${put.status}`);
  await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
  const sse = watch(order.id);
  await sse.until((o) => o.files.every((f) => f.status === 'processed'), 'file processed');
  return { id: order.id, code: order.pickupCode, sse };
}

const step = (msg) => console.log(`  ok  ${msg}`);

const { accessToken: token } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const socketEvents = [];
const socket = io(`${ORIGIN}/dashboard`, { auth: { token }, transports: ['websocket'] });
socket.on('order', (o) => socketEvents.push(o));
await new Promise((resolve, reject) => {
  socket.on('connect', resolve);
  socket.on('connect_error', reject);
});
step('dashboard socket connected');

console.log('Pay by shop QR');
const a = await newOrder(5);
step(`order ${a.code}: 5 pages processed, live over SSE`);
let o = await call('POST', `/orders/${a.id}/checkout`, { choice: 'qr' });
assert.equal(o.status, 'awaiting_payment');
assert.ok(o.qrCodes.length >= 1 && o.qrCodes[0].imageUrl.startsWith('http'), 'shop QR returned');
step(`checkout by QR: ${o.qrCodes.map((q) => q.label).join(', ')} QR shown, Rs ${o.totalPaisa / 100}`);
o = await call('POST', `/orders/${a.id}/claim-paid`);
assert.equal(o.status, 'payment_claimed');
await sleep(800);
assert.ok(socketEvents.some((e) => e.id === a.id && e.column === 'check_payment' && e.paymentStatus === 'claimed'), 'dashboard saw the claim');
step('"I\'ve paid" reached the dashboard Check payment column');
await call('POST', `/shop/orders/${a.id}/reject-payment`, {}, token);
o = await a.sse.until((x) => x.status === 'awaiting_payment' && x.customerMessage, 'rejection message');
step(`amount not received -> customer sees: "${o.customerMessage.slice(0, 50)}..."`);
await call('POST', `/orders/${a.id}/claim-paid`);
const card = await call('POST', `/shop/orders/${a.id}/confirm-payment`, null, token);
assert.equal(card.column, 'printing');
o = await a.sse.until((x) => x.status === 'queued', 'queued');
assert.ok(o.queuePosition >= 1);
step(`confirmed -> queued #${o.queuePosition}`);
await call('POST', `/dev/orders/${a.id}/simulate-print`);
o = await a.sse.until((x) => x.status === 'ready', 'ready');
step(`printing -> ready (SSE path: ${a.sse.statuses.join(' > ')})`);
await call('POST', `/shop/orders/${a.id}/hand-over`, null, token);
await a.sse.until((x) => x.status === 'completed', 'completed');
step('handed over -> completed');
a.sse.close();

console.log('Pay at pickup');
const b = await newOrder(2);
o = await call('POST', `/orders/${b.id}/checkout`, { choice: 'pickup' });
assert.equal(o.status, 'queued');
step(`order ${b.code} goes straight to the queue`);
await call('POST', `/dev/orders/${b.id}/simulate-print`);
o = await b.sse.until((x) => x.status === 'ready', 'ready');
assert.ok(o.qrCodes.length >= 1, 'ready screen shows the QR again');
const tc = await call('GET', '/shop/to-collect', null, token);
assert.ok(tc.orders.some((x) => x.id === b.id));
step(`on the To collect list (${tc.count} orders, Rs ${tc.totalPaisa / 100}); Ready screen shows the shop QR again`);
await assert.rejects(call('POST', `/shop/orders/${b.id}/hand-over`, null, token), /Mark this order paid/);
step('cannot hand over before Mark paid');
await call('POST', `/shop/orders/${b.id}/mark-paid`, null, token);
await b.sse.until((x) => x.status === 'completed' && x.paymentStatus === 'paid', 'paid + completed');
step('marked paid -> completed');
b.sse.close();

console.log('Cash at the counter');
const c = await newOrder(1);
o = await call('POST', `/orders/${c.id}/checkout`, { choice: 'counter' });
assert.equal(o.paymentMethod, 'counter');
assert.equal(o.qrCodes.length, 0);
await assert.rejects(call('POST', `/orders/${c.id}/claim-paid`), /counter/);
step(`order ${c.code}: no QR, "I've paid" refused`);
o = await call('POST', `/orders/${c.id}/checkout`, { choice: 'qr' });
assert.equal(o.paymentMethod, 'static_qr');
step('customer switched to QR before paying');
await call('POST', `/shop/orders/${c.id}/confirm-payment`, null, token);
await c.sse.until((x) => x.status === 'queued', 'queued');
step('shop confirmed cash without a claim -> queued');
c.sse.close();

const poster = await fetch(`${API}/shop/poster.pdf`, { headers: { authorization: `Bearer ${token}` } });
const pdf = Buffer.from(await poster.arrayBuffer());
assert.equal(poster.headers.get('content-type'), 'application/pdf');
assert.ok(pdf.subarray(0, 5).toString() === '%PDF-');
step(`QR poster PDF (${pdf.length} bytes)`);

socket.close();
console.log('\nAll flows passed.');
process.exit(0);
