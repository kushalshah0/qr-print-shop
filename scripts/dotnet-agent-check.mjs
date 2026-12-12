#!/usr/bin/env node
/**
 * The .NET agent's Core against a real server: the Cli (pretend printers, everything else
 * real) pairs with the demo shop, prints a B/W order that jams once, is reprinted, then
 * reprinted again from the PC's own copy, prints a colour order on the colour printer, and
 * stops when the PC is removed on the dashboard. Runs the Cli in the SDK container.
 *
 *   node scripts/dotnet-agent-check.mjs [origin]     (default https://print.kushal.eu.cc)
 *
 * Needs a server that sends printSettings. Creates 2 orders in the demo shop.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { PDFDocument } = require('pdf-lib');
const { io } = require('socket.io-client');

const ORIGIN = process.argv[2] || 'https://print.kushal.eu.cc';
const API = `${ORIGIN}/api`;
const SLUG = 'sharma-photocopy';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEV = join(ROOT, 'agent', 'dev.sh');
const DATA = '.cli-data-check'; // under agent/, so the container sees it as /src/.cli-data-check
const CLI = ['dotnet', 'run', '--project', 'QrPrint.Agent.Cli', '--no-launch-profile', '--'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (m) => console.log(`  ok  ${m}`);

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

async function until(fn, label, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function newOrder(pages, choice, { color = false } = {}) {
  const order = await call('POST', '/orders', { shopSlug: SLUG });
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]);
  const bytes = Buffer.from(await doc.save());
  const up = await call('POST', `/orders/${order.id}/files/upload-url`, { fileName: `dotnet-check-${pages}p.pdf`, contentType: 'application/pdf', size: bytes.length });
  const put = await fetch(up.uploadUrl, { method: 'PUT', headers: up.headers, body: bytes });
  assert.ok(put.ok, `upload ${put.status}`);
  await call('POST', `/orders/${order.id}/files`, { fileId: up.fileId });
  await until(async () => (await call('GET', `/orders/${order.id}`)).files.every((f) => f.status === 'processed'), 'file processed');
  if (color) await call('PATCH', `/orders/${order.id}/files/${up.fileId}`, { colorMode: 'color' });
  await call('POST', `/orders/${order.id}/checkout`, { choice });
  return { id: order.id, fileId: up.fileId, code: order.pickupCode };
}
const status = async (id) => (await call('GET', `/orders/${id}`)).status;

const env = { ...process.env, QRPRINT_DATA: `/src/${DATA}` };
rmSync(join(ROOT, 'agent', DATA), { recursive: true, force: true });

console.log('Building the Cli');
const build = spawnSync(DEV, ['dotnet', 'build', 'QrPrint.Agent.Cli', '-v', 'q', '-nologo'], { env, encoding: 'utf8' });
assert.equal(build.status, 0, build.stdout + build.stderr);

const { accessToken: shop } = await call('POST', '/auth/login', { phone: '9800000000', password: 'print1234' });
const dash = io(`${ORIGIN}/dashboard`, { auth: { token: shop }, transports: ['websocket'] });
let agentsSeen = [];
dash.on('agents', (list) => (agentsSeen = list));
await new Promise((r) => dash.on('connect', r));

let agentId = null;
let cli = null;
let output = '';
const cleanup = async () => {
  if (agentId) await call('DELETE', `/shop/agents/${agentId}`, null, shop).catch(() => undefined);
  if (cli && cli.exitCode === null) cli.kill('SIGTERM');
  dash.close();
};

try {
  console.log('Pairing');
  const { code } = await call('POST', '/shop/agents/pair', null, shop);
  const pair = spawnSync(DEV, [...CLI, 'pair', code, '--origin', ORIGIN, '--name', 'Counter PC (.NET check)'], { env, encoding: 'utf8' });
  assert.equal(pair.status, 0, pair.stdout + pair.stderr);
  assert.match(pair.stdout, /Paired with Sharma Photocopy/);
  step('Cli paired with the 6-digit code');

  cli = spawn(DEV, [...CLI, 'run', '--print-ms', '800', '--fail', '1'], { env });
  cli.stdout.on('data', (d) => (output += d));
  cli.stderr.on('data', (d) => (output += d));
  const exited = new Promise((r) => cli.on('exit', r));
  const agent = await until(() => agentsSeen.find((a) => a.deviceName === 'Counter PC (.NET check)' && a.online && a.printers.length === 2), 'agent online on the dashboard');
  agentId = agent.id;
  assert.match(agent.version ?? '', /^cli-/);
  step(`online on the dashboard: version ${agent.version}, printers ${agent.printers.map((p) => p.name).join(' + ')}`);

  console.log('Jam, reprint, reprint from the PC copy');
  const a = await newOrder(2, 'pickup');
  await until(async () => (await status(a.id)) === 'failed', 'failed after the jam');
  const card = (await call('GET', '/shop/queue', null, shop)).find((o) => o.id === a.id);
  assert.match(card.files[0].error, /Paper jam in tray 1/);
  step(`order ${a.code}: jam reported, the card says "${card.files[0].error}"`);
  await call('POST', `/shop/files/${a.fileId}/reprint`, null, shop);
  await until(async () => (await status(a.id)) === 'ready', 'ready after reprint');
  assert.match(output, /-print-to "HP LaserJet M111w" -print-settings "1x,simplex,monochrome"/);
  step('Reprint -> printed on the HP with the server\'s settings -> Ready');
  await sleep(3000); // the server deletes its copy right after "done"
  await call('POST', `/shop/files/${a.fileId}/reprint`, null, shop);
  await until(async () => (await status(a.id)) === 'ready' && /printing on "HP LaserJet M111w".*\(reprint\)/.test(output), 'reprint from the PC copy');
  step('second reprint after the server deleted the file -> printed from the copy saved on the PC');

  console.log('Colour');
  const b = await newOrder(1, 'pickup', { color: true });
  await until(async () => (await status(b.id)) === 'ready', 'colour order ready');
  assert.match(output, /-print-to "Epson EcoTank L3250" -print-settings "1x,simplex,color"/);
  step(`order ${b.code}: colour -> Epson EcoTank with "1x,simplex,color" -> Ready`);

  console.log('Remove the PC');
  await call('DELETE', `/shop/agents/${agentId}`, null, shop);
  agentId = null;
  const code2 = await Promise.race([exited, sleep(60_000).then(() => 'still running')]);
  assert.equal(code2, 2, `Cli exit: ${code2}`);
  assert.match(output, /Stopped: .*(removed|not paired)/);
  step('removed on the dashboard -> the Cli stopped with the server\'s sentence');
  console.log('\n.NET agent Core check passed.');
} catch (err) {
  console.error(`\nFAILED: ${err.message}\n--- Cli output ---\n${output}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  rmSync(join(ROOT, 'agent', DATA), { recursive: true, force: true });
}
