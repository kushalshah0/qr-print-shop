#!/usr/bin/env node
/**
 * Clears the demo shop's board after test runs: removes every paired PC, writes off unpaid
 * pay-at-pickup orders, hands over Ready ones, and fails + closes anything stuck in Printing.
 * Goes through the API like the dashboard would. Local only.
 *
 *   node scripts/dev-clean.mjs [apiOrigin]
 */
const ORIGIN = process.argv[2] || process.env.API_URL || 'http://localhost:4000';
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(ORIGIN)) {
  console.error(`Refusing to clean ${ORIGIN}: local API only.`);
  process.exit(1);
}
const API = `${ORIGIN}/api`;

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
  return json;
}

const { accessToken: token } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const count = { pcs: 0, writtenOff: 0, handedOver: 0, closed: 0, failedSkipped: 0 };

for (const a of await call('GET', '/shop/agents', null, token)) {
  await call('DELETE', `/shop/agents/${a.id}`, null, token);
  count.pcs++;
}

for (const o of await call('GET', '/shop/queue', null, token)) {
  try {
    if (o.column === 'to_collect') {
      await call('POST', `/shop/orders/${o.id}/write-off`, {}, token);
      count.writtenOff++;
    } else if (o.status === 'ready') {
      await call('POST', `/shop/orders/${o.id}/hand-over`, {}, token);
      count.handedOver++;
    } else if (['queued', 'printing', 'failed'].includes(o.status)) {
      for (const f of o.files) if (!['done', 'failed'].includes(f.status)) await call('POST', `/shop/files/${f.id}/fail`, { message: 'Cleared after a test run' }, token);
      await call('POST', `/shop/orders/${o.id}/close`, {}, token);
      count.closed++;
    }
  } catch (err) {
    count.failedSkipped++;
    console.warn(`  ${o.pickupCode}: ${err.message}`);
  }
}

// Pay-at-pickup orders still printing land in To collect once closed; one more pass catches them.
for (const o of await call('GET', '/shop/queue', null, token)) {
  if (o.column === 'to_collect') {
    await call('POST', `/shop/orders/${o.id}/write-off`, {}, token).catch(() => undefined);
    count.writtenOff++;
  }
}
console.log(`Removed ${count.pcs} PCs; wrote off ${count.writtenOff}, handed over ${count.handedOver}, closed ${count.closed} orders${count.failedSkipped ? `; ${count.failedSkipped} skipped` : ''}.`);
