#!/usr/bin/env node
/**
 * Photo layouts (V1): the owner prices a colour passport sheet, a customer uploads a photo and
 * switches it between passport sheet, four-up and whole page; the worker rebuilds the page
 * each time and the price follows. Fails loudly on anything unexpected.
 *
 *   node scripts/layout-flow.mjs [apiBase] [shopSlug]
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('sharp');

const API = process.argv[2] || 'http://localhost:4000/api';
const SLUG = process.argv[3] || 'sharma-photocopy';

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}: ${json.message ?? JSON.stringify(json)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function refused(promise, pattern) {
  try {
    await promise;
  } catch (e) {
    assert.equal(e.status, 400, e.message);
    assert.match(String(e.body.message), pattern);
    return String(e.body.message);
  }
  throw new Error(`expected a refusal matching ${pattern}`);
}

async function settled(orderId, fileId) {
  for (let i = 0; i < 60; i++) {
    const order = await call('GET', `/orders/${orderId}`);
    const f = order.files.find((x) => x.id === fileId);
    if (f.status !== 'processing' && f.status !== 'uploading') return { order, file: f };
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('The photo was not rebuilt within 30 s. Is the worker running?');
}

const { accessToken: token } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const before = await call('GET', '/shop/settings', undefined, token);
const restore = { minOrderPaisa: before.minOrderPaisa, rules: before.prices, layoutPrices: ['bw', 'color'].map((c) => ({ layout: 'passport', colorMode: c, pricePerPagePaisa: before.layoutPrices.find((r) => r.layout === 'passport' && r.colorMode === c)?.pricePerPagePaisa ?? null })) };

try {
  const s = await call('PUT', '/shop/prices', { ...restore, layoutPrices: [{ layout: 'passport', colorMode: 'color', pricePerPagePaisa: 15000 }, { layout: 'passport', colorMode: 'bw', pricePerPagePaisa: null }] }, token);
  assert.deepEqual(s.layoutPrices.filter((r) => r.layout === 'passport'), [{ layout: 'passport', colorMode: 'color', pricePerPagePaisa: 15000 }]);
  console.log('1. Owner set a colour passport sheet at Rs 150, no B/W');

  const shop = await call('GET', `/shops/${SLUG}`);
  assert.ok(shop.prices.some((p) => p.layout === 'passport' && p.colorMode === 'color'));

  const order = await call('POST', '/orders', { shopSlug: SLUG });
  assert.deepEqual(order.layoutPrices, [{ layout: 'passport', colorMode: 'color', pricePerPagePaisa: 15000 }]);
  const photo = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: '#0A7C8C' } }).jpeg().toBuffer();
  const { fileId, uploadUrl, headers } = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'me.jpg', contentType: 'image/jpeg', size: photo.length });
  assert.ok((await fetch(uploadUrl, { method: 'PUT', headers, body: photo })).ok);
  await call('POST', `/orders/${order.id}/files`, { fileId });
  let { file } = await settled(order.id, fileId);
  assert.equal(file.kind, 'photo');
  assert.equal(file.layout, 'fit');
  console.log(`2. Photo uploaded: ${file.layout}, Rs ${file.pricePaisa / 100}`);

  console.log(`3. B/W passport refused: ${await refused(call('PATCH', `/orders/${order.id}/files/${fileId}`, { layout: 'passport' }), /does not print B\/W passport/)}`);

  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { layout: 'passport', colorMode: 'color' });
  ({ file } = await settled(order.id, fileId));
  assert.equal(file.status, 'processed');
  assert.equal(file.perPage, 8);
  assert.equal(file.sides, 'single');
  assert.equal(file.pricePaisa, 15000);
  assert.ok(file.thumbnailUrl);
  const preview = await sharp(Buffer.from(await (await fetch(file.thumbnailUrl)).arrayBuffer())).metadata();
  assert.equal(preview.height, 320);
  console.log(`4. Passport sheet, 8 photos: Rs ${file.pricePaisa / 100}, preview ${preview.width}×${preview.height}`);

  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { perPage: 25, copies: 2 });
  ({ file } = await settled(order.id, fileId));
  assert.equal(file.perPage, 25);
  assert.equal(file.pricePaisa, 30000);
  console.log(`5. 25 photos, 2 sheets: Rs ${file.pricePaisa / 100}`);

  console.log(`6. Bad count refused: ${await refused(call('PATCH', `/orders/${order.id}/files/${fileId}`, { perPage: 7 }), /Choose 4, 8, 12, 25/)}`);
  console.log(`7. Both sides refused: ${await refused(call('PATCH', `/orders/${order.id}/files/${fileId}`, { sides: 'double' }), /one side/)}`);

  // Two quick changes: the last one wins.
  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { layout: 'n_up' });
  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { perPage: 4, copies: 1 });
  ({ file } = await settled(order.id, fileId));
  assert.equal(file.layout, 'n_up');
  assert.equal(file.perPage, 4);
  const page = shop.prices.find((p) => p.layout === 'fit' && p.colorMode === 'color' && p.sides === 'single').pricePerPagePaisa;
  assert.equal(file.pricePaisa, page);
  console.log(`8. Four on a page (after two quick changes): Rs ${file.pricePaisa / 100}, a normal colour page`);

  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { layout: 'fit' });
  ({ file } = await settled(order.id, fileId));
  assert.equal(file.layout, 'fit');
  assert.equal(file.perPage, null);
  console.log('9. Back to the whole page');

  await call('PATCH', `/orders/${order.id}/files/${fileId}`, { layout: 'passport' });
  ({ file } = await settled(order.id, fileId));
  const done = await call('POST', `/orders/${order.id}/checkout`, { choice: 'counter' });
  assert.equal(done.status, 'awaiting_payment');
  console.log(`10. Checked out with a passport sheet: total Rs ${done.totalPaisa / 100}, pickup code ${done.pickupCode}`);
  console.log(`    order ${order.id}`);
} finally {
  await call('PUT', '/shop/prices', restore, token);
  console.log('Prices restored');
}
