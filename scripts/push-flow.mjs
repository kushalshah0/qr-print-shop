#!/usr/bin/env node
/**
 * Web push "ready" alert, end to end without a browser: this script plays the customer's
 * browser (its own P-256 keys) and the push service (a local HTTPS server). It subscribes on
 * an order, the dev "Simulate print" makes it Ready, and the push service must receive one
 * encrypted message, which is decrypted here (RFC 8291 aes128gcm) and checked.
 *
 *   node scripts/push-flow.mjs [apiOrigin]
 *
 * The API must run with ENABLE_DEV_ROUTES=true, VAPID keys set, no shop PC online, and trust
 * the test certificate (web-push only talks https):
 *   mkdir -p /tmp/qrp/push-test && cd /tmp/qrp/push-test && openssl req -x509 -newkey ec \
 *     -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout key.pem -out cert.pem -days 30 \
 *     -subj /CN=localhost -addext subjectAltName=DNS:localhost
 *   NODE_EXTRA_CA_CERTS=/tmp/qrp/push-test/cert.pem node apps/api/dist/main.js
 */
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');

const API = `${process.argv[2] || 'http://localhost:4000'}/api`;
const CERT_DIR = '/tmp/qrp/push-test';
const step = (m) => console.log(`  ok  ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function call(method, path, body) {
  const res = await fetch(API + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}: ${json.message}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

// The "browser": a P-256 key pair and a 16-byte auth secret, as PushManager.subscribe() makes.
const ua = createECDH('prime256v1');
ua.generateKeys();
const auth = randomBytes(16);

/** RFC 8291 / RFC 8188 decryption of one aes128gcm push message. */
function decrypt(body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const ecdhSecret = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  return padded.subarray(0, padded.lastIndexOf(2)).toString('utf8'); // strip the 0x02 delimiter and padding
}

// The "push service".
const received = [];
const server = createServer({ key: readFileSync(`${CERT_DIR}/key.pem`), cert: readFileSync(`${CERT_DIR}/cert.pem`) }, (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(201).end();
  });
});
await new Promise((r) => server.listen(0, 'localhost', r));
const endpoint = `https://localhost:${server.address().port}/push/${b64url(randomBytes(12))}`;

const { publicKey } = await call('GET', '/push/key');
assert.ok(publicKey, 'the API has no VAPID keys (push is off)');

// A pay-at-pickup order, so it goes straight to the queue.
const order = await call('POST', '/orders', { shopSlug: 'sharma-photocopy' });
const doc = await PDFDocument.create();
doc.addPage([595, 842]);
const bytes = Buffer.from(await doc.save());
const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: 'notes.pdf', contentType: 'application/pdf', size: bytes.length });
await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
for (let i = 0; i < 60 && !(await call('GET', `/orders/${order.id}`)).files.every((f) => f.status === 'processed'); i++) await sleep(500);
await call('POST', `/orders/${order.id}/checkout`, { choice: 'pickup' });

await assert.rejects(call('POST', `/orders/${order.id}/push`, { endpoint: 'http://insecure.example/x', keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } }), /400/);
await call('POST', `/orders/${order.id}/push`, { endpoint, keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } });
await sleep(1500);
assert.equal(received.length, 0, 'an alert was sent before the order was ready');
step(`order ${order.pickupCode}: "Tell me when it's ready" saved; nothing sent while queued`);

await call('POST', `/dev/orders/${order.id}/simulate-print`);
for (let i = 0; i < 60 && !received.length; i++) await sleep(500);
assert.equal(received.length, 1, 'no alert arrived');
const msg = received[0];
assert.equal(msg.headers['content-encoding'], 'aes128gcm');
assert.match(msg.headers.authorization, /^vapid t=.+, k=/);
assert.equal(msg.headers.urgency, 'high');
const payload = JSON.parse(decrypt(msg.body));
assert.equal(payload.title, `${order.pickupCode} is ready`);
assert.match(payload.body, /Sharma Photocopy and pay Rs 10/);
assert.match(payload.url, new RegExp(`/s/sharma-photocopy/o/${order.id}$`));
step(`Ready -> one encrypted alert: "${payload.title}: ${payload.body}"`);

// Further changes don't alert again: the subscription was used up.
await sleep(3000);
assert.equal(received.length, 1, 'alerted twice');
step('sent once; the subscription is deleted after use');

server.close();
console.log('\nPush flow passed.');
process.exit(0);
