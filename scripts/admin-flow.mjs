#!/usr/bin/env node
/**
 * Accounts and admin, end to end through the API: sign-up, approval, logins and sessions,
 * staff management, suspension, admin accounts, stats, health and the activity log.
 * Deletes the shops it creates at the end.
 *
 *   node --env-file=.env scripts/admin-flow.mjs [apiOrigin]
 *
 * Needs the seeded local admin (npm run seed): admin@example.com / admin-print-1234,
 * or ADMIN_EMAIL / ADMIN_PASSWORD.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { prisma } = require('../packages/db/dist');
const { io } = require('socket.io-client');

const ORIGIN = process.argv[2] || 'http://localhost:4000';
const API = `${ORIGIN}/api`;
const ADMIN = { email: process.env.ADMIN_EMAIL || 'admin@example.com', password: process.env.ADMIN_PASSWORD || 'admin-print-1234' };
const step = (m) => console.log(`  ok  ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { body, token } = {}) {
  // Logins are limited to 5 a minute per IP and this test logs in often: wait out a 429.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 429 && attempt < 6) {
      console.log(`      (rate limited on ${path}, waiting 15 s)`);
      await sleep(15_000);
      continue;
    }
    const json = res.status === 204 ? null : await res.json().catch(() => null);
    return { status: res.status, body: json };
  }
}
async function ok(method, path, opts) {
  const r = await call(method, path, opts);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status}: ${r.body?.message}`);
  return r.body;
}

const run = Date.now().toString(36).slice(-5);
const phone = (n) => `98${String(Date.now()).slice(-7)}${n}`;
const ownerPhone = phone(1);
const staffPhone = phone(2);
const slug = `test-print-${run}`; // made from the shop name
const created = [];

try {
  // --- Sign-up ---
  const avail = await ok('GET', `/auth/slug-available?slug=${slug}`);
  assert.equal(avail.available, true);
  assert.equal((await ok('GET', '/auth/slug-available?slug=admin')).available, false);
  assert.equal((await ok('GET', '/auth/slug-available?slug=sharma-photocopy')).available, false);

  const bad = await call('POST', '/auth/signup', { body: { shopName: 'X', slug: 'a', address: '', ownerName: '', phone: '12', password: '1', acceptTerms: false } });
  assert.equal(bad.status, 400);

  const signup = await ok('POST', '/auth/signup', {
    body: { shopName: `Test Print ${run}`, address: 'New Road, Kathmandu', ownerName: 'Hari Test', phone: ownerPhone, password: 'blue-printer-42', acceptTerms: true },
  });
  const shopRow = await prisma.shop.findUnique({ where: { slug } });
  created.push(shopRow.id);
  assert.equal(signup.shop.status, 'pending');
  assert.equal((await call('POST', '/auth/signup', { body: { shopName: 'Again', address: 'Somewhere', ownerName: 'X', phone: ownerPhone, password: 'blue-printer-42', acceptTerms: true } })).status, 409);
  // The same name again gets the next free address.
  const twin = await ok('POST', '/auth/signup', { body: { shopName: `Test Print ${run}`, address: 'Somewhere', ownerName: 'Twin', phone: phone(3), password: 'blue-printer-42', acceptTerms: true } });
  assert.equal(twin.shop.slug, `${slug}-2`);
  created.push((await prisma.shop.findUnique({ where: { slug: twin.shop.slug } })).id);
  assert.equal((await call('GET', `/shops/${slug}`)).status, 404, 'a pending shop must not be public');
  step(`sign-up ${slug}: pending, not public, address and phone checks work`);

  const pendingLogin = await call('POST', '/auth/login', { body: { phone: ownerPhone, password: 'blue-printer-42' } });
  assert.equal(pendingLogin.status, 403);
  assert.match(pendingLogin.body.message, /waiting for approval/);
  assert.equal((await call('POST', '/auth/login', { body: { phone: ownerPhone, password: 'wrong-password-1' } })).status, 401, 'wrong password must not reveal the status');
  step('owner cannot log in while pending (and a wrong password says nothing about it)');

  // --- Admin ---
  assert.equal((await call('POST', '/admin/auth/login', { body: { email: ADMIN.email, password: 'nope' } })).status, 401);
  const admin = await ok('POST', '/admin/auth/login', { body: ADMIN });
  const at = admin.accessToken;
  const shopLogin = await ok('POST', '/auth/login', { body: { phone: '9800000000', password: 'print1234' } });
  assert.equal((await call('GET', '/admin/overview', { token: shopLogin.accessToken })).status, 401, 'a shop token must not open /admin');
  assert.equal((await call('GET', '/shop/me', { token: at })).status, 401, 'an admin token must not open the shop dashboard');
  step('admin login; shop and admin tokens are not interchangeable');

  const overview = await ok('GET', '/admin/overview', { token: at });
  assert.ok(overview.pending.some((p) => p.slug === slug), 'the sign-up shows in the pending list');
  assert.equal(overview.series.length, 30);
  const health = await ok('GET', '/admin/health', { token: at });
  assert.equal(health.database.ok, true);
  assert.ok(health.queues.some((q) => q.name === 'process-file'));
  step(`overview (${overview.shops.total} shops, ${overview.orders.last30d} orders in 30 days) and health (db ${health.database.latencyMs} ms, worker ${health.worker.alive ? 'alive' : 'NOT seen'})`);

  const list = await ok('GET', '/admin/shops?status=pending', { token: at });
  assert.ok(list.items.some((s) => s.slug === slug));
  assert.equal((await call('POST', `/admin/shops/${shopRow.id}/status`, { token: at, body: { action: 'suspend', reason: 'x' } })).status, 400, 'reason too short');
  assert.equal((await call('POST', `/admin/shops/${shopRow.id}/status`, { token: at, body: { action: 'reactivate' } })).status, 409, 'a pending shop cannot be reactivated');
  const approved = await ok('POST', `/admin/shops/${shopRow.id}/status`, { token: at, body: { action: 'approve' } });
  assert.equal(approved.shop.status, 'active');
  assert.ok(approved.shop.planExpiresAt, 'trial starts at approval');
  assert.equal((await call('GET', `/shops/${slug}`)).status, 200);
  step(`approved: active, trial until ${approved.shop.planExpiresAt.slice(0, 10)}, shop page public`);

  // --- Owner ---
  const owner = await ok('POST', '/auth/login', { body: { phone: ownerPhone, password: 'blue-printer-42' } });
  assert.equal(owner.mustChangePassword, false);
  const me = await ok('GET', '/shop/me', { token: owner.accessToken });
  assert.equal(me.user.role, 'owner');

  const added = await ok('POST', '/shop/users', { token: owner.accessToken, body: { phone: staffPhone, name: 'Sita Staff' } });
  assert.equal(added.user.role, 'staff');
  assert.match(added.temporaryPassword, /^[a-z2-9]{10}$/);
  assert.equal((await call('POST', '/shop/users', { token: owner.accessToken, body: { phone: '9800000000', name: 'Taken' } })).status, 409);
  step('owner adds a staff login (temporary password shown once; a phone used elsewhere is refused)');

  const staff = await ok('POST', '/auth/login', { body: { phone: staffPhone, password: added.temporaryPassword } });
  assert.equal(staff.mustChangePassword, true);
  assert.equal((await call('POST', '/shop/users', { token: staff.accessToken, body: { phone: phone(4), name: 'No' } })).status, 403, 'staff cannot add logins');
  assert.equal((await call('POST', '/auth/password', { token: staff.accessToken, body: { currentPassword: 'wrong', newPassword: 'green-toner-77' } })).status, 403);
  const changed = await ok('POST', '/auth/password', { token: staff.accessToken, body: { currentPassword: added.temporaryPassword, newPassword: 'green-toner-77' } });
  assert.equal((await call('GET', '/shop/me', { token: staff.accessToken })).status, 401, 'the old token ends after a password change');
  assert.equal((await call('GET', '/shop/me', { token: changed.accessToken })).status, 200, 'the new token works');
  step('staff must change the temporary password; old session ends, new token works');

  // Owner can't lock themselves out.
  const ownerId = me.user.id;
  assert.equal((await call('PATCH', `/shop/users/${ownerId}`, { token: owner.accessToken, body: { role: 'staff' } })).status, 400);
  assert.equal((await call('DELETE', `/shop/users/${ownerId}`, { token: owner.accessToken })).status, 400);
  step('owner cannot demote, turn off or remove their own login');

  // Turning staff off ends their live dashboard at once.
  const sock = io(`${ORIGIN}/dashboard`, { auth: { token: changed.accessToken }, transports: ['websocket'] });
  await new Promise((resolve, reject) => {
    sock.on('connect', resolve);
    sock.on('connect_error', reject);
    setTimeout(() => reject(new Error('dashboard socket did not connect')), 15_000);
  });
  const kicked = new Promise((resolve) => sock.on('auth_error', (e) => resolve(e.message)));
  await ok('PATCH', `/shop/users/${added.user.id}`, { token: owner.accessToken, body: { disabled: true } });
  assert.match(await Promise.race([kicked, sleep(10_000).then(() => 'not kicked')]), /turned off/);
  sock.close();
  assert.equal((await call('GET', '/shop/me', { token: changed.accessToken })).status, 401);
  assert.equal((await call('POST', '/auth/login', { body: { phone: staffPhone, password: 'green-toner-77' } })).status, 403);
  await ok('PATCH', `/shop/users/${added.user.id}`, { token: owner.accessToken, body: { disabled: false } });
  assert.equal((await call('POST', '/auth/login', { body: { phone: staffPhone, password: 'green-toner-77' } })).status, 200);
  step('turning staff off closes their live board at once and blocks login; turning back on works');

  // --- Admin manages the shop's logins ---
  const reset = await ok('POST', `/admin/shop-users/${ownerId}/reset-password`, { token: at });
  assert.equal((await call('GET', '/shop/me', { token: owner.accessToken })).status, 401, 'reset ends the owner session');
  const owner2 = await ok('POST', '/auth/login', { body: { phone: ownerPhone, password: reset.temporaryPassword } });
  assert.equal(owner2.mustChangePassword, true);
  const owner3 = await ok('POST', '/auth/password', { token: owner2.accessToken, body: { currentPassword: reset.temporaryPassword, newPassword: 'red-ink-2027' } });
  step('admin resets the owner password; owner logs in with it and must change it');

  const detail = await ok('GET', `/admin/shops/${shopRow.id}`, { token: at });
  assert.equal(detail.users.length, 2);
  await ok('PATCH', `/admin/shops/${shopRow.id}`, { token: at, body: { plan: 'monthly', planExpiresAt: '2027-12-31', adminNotes: 'Paid Rs 150 by eSewa' } });
  const afterPlan = await ok('GET', `/admin/shops/${shopRow.id}`, { token: at });
  assert.equal(afterPlan.shop.plan, 'monthly');
  assert.equal(afterPlan.shop.adminNotes, 'Paid Rs 150 by eSewa');
  assert.equal((await call('PATCH', `/admin/shops/${shopRow.id}`, { token: at, body: { slug: 'sharma-photocopy' } })).status, 409);
  step('admin sets plan (monthly to 2027-12-31) and notes; a taken address is refused');

  // --- Suspension ---
  const sock2 = io(`${ORIGIN}/dashboard`, { auth: { token: owner3.accessToken }, transports: ['websocket'] });
  await new Promise((r, j) => (sock2.on('connect', r), setTimeout(() => j(new Error('socket')), 15_000)));
  const kicked2 = new Promise((resolve) => sock2.on('auth_error', (e) => resolve(e.message)));
  await ok('POST', `/admin/shops/${shopRow.id}/status`, { token: at, body: { action: 'suspend', reason: 'Plan unpaid since March' } });
  assert.match(await Promise.race([kicked2, sleep(10_000).then(() => 'not kicked')]), /suspended: Plan unpaid since March/);
  sock2.close();
  const suspendedLogin = await call('POST', '/auth/login', { body: { phone: ownerPhone, password: 'red-ink-2027' } });
  assert.equal(suspendedLogin.status, 403);
  assert.match(suspendedLogin.body.message, /Plan unpaid since March/);
  assert.equal((await call('GET', `/shops/${slug}`)).status, 404);
  await ok('POST', `/admin/shops/${shopRow.id}/status`, { token: at, body: { action: 'reactivate' } });
  assert.equal((await call('POST', '/auth/login', { body: { phone: ownerPhone, password: 'red-ink-2027' } })).status, 200);
  step('suspend closes the live board with the reason, blocks login and the shop page; reactivate restores');

  // --- Rejection of another sign-up ---
  const slug2 = `reject-me-${run}`;
  const phone2 = phone(5);
  await ok('POST', '/auth/signup', { body: { shopName: `Reject Me ${run}`, address: 'Somewhere far', ownerName: 'R', phone: phone2, password: 'blue-printer-42', acceptTerms: true } });
  const s2 = await prisma.shop.findUnique({ where: { slug: slug2 } });
  created.push(s2.id);
  await ok('POST', `/admin/shops/${s2.id}/status`, { token: at, body: { action: 'reject', reason: 'Not a print shop' } });
  const rejected = await call('POST', '/auth/login', { body: { phone: phone2, password: 'blue-printer-42' } });
  assert.match(rejected.body.message, /not approved: Not a print shop/);
  step('a rejected sign-up sees the reason at login');

  // --- Admins ---
  const newAdmin = await ok('POST', '/admin/admins', { token: at, body: { email: `ops-${run}@example.com`, name: 'Ops Test' } });
  const na = await ok('POST', '/admin/auth/login', { body: { email: `ops-${run}@example.com`, password: newAdmin.temporaryPassword } });
  assert.equal(na.admin.mustChangePassword, true);
  await ok('PATCH', `/admin/admins/${newAdmin.admin.id}`, { token: at, body: { disabled: true } });
  assert.equal((await call('GET', '/admin/me', { token: na.accessToken })).status, 401);
  assert.equal((await call('PATCH', `/admin/admins/${admin.admin.id}`, { token: at, body: { disabled: true } })).status, 400, 'cannot turn yourself off');
  step('admin adds another admin (must change password) and turns them off');

  // --- Activity log ---
  const audit = await ok('GET', `/admin/audit?shopId=${shopRow.id}`, { token: at });
  const actions = audit.items.map((i) => i.action);
  for (const a of ['shop.signed_up', 'shop.approved', 'user.created', 'user.password_changed', 'user.updated', 'user.password_reset', 'shop.plan_changed', 'shop.suspended', 'shop.reactivated']) {
    assert.ok(actions.includes(a), `activity log has ${a}`);
  }
  assert.ok(!JSON.stringify(audit).match(/blue-printer|green-toner|red-ink/), 'no passwords in the log');
  step(`activity log: ${audit.total} entries for the shop, no passwords`);

  await prisma.adminUser.delete({ where: { id: newAdmin.admin.id } });
  console.log('\nAdmin flow passed.');
} finally {
  for (const id of created) await prisma.shop.delete({ where: { id } }).catch(() => undefined);
  await prisma.auditLog.deleteMany({ where: { shopId: { in: created } } }).catch(() => undefined);
  await prisma.$disconnect();
}
