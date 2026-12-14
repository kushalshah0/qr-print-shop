#!/usr/bin/env node
/**
 * Sign-up to approval in Brave: a shop signs up on /signup, can't log in while pending, an admin
 * approves it from /admin, adds a staff login (temporary password), the staff member is made to
 * choose their own, and suspending the shop signs the owner out with the reason. Also opens every
 * admin page for a screenshot. The shop and its activity are deleted at the end.
 *
 *   node --env-file=.env scripts/e2e-admin.mjs [webOrigin] [screenshotDir]      (HEADED=1 to watch)
 *
 * Needs the seeded admin (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD, defaults from seed.ts), and the
 * API started with a sign-up limit above 3 if run more than three times in 10 minutes.
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const { prisma } = require('../packages/db/dist');

const WEB = process.argv[2] || 'http://localhost:3000';
const OUT = process.argv[3] || '/tmp/qrp/shots';
const BROWSER = process.env.BROWSER_PATH || '/usr/bin/brave-browser';
const HEADED = process.env.HEADED === '1';
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'admin-print-1234';
mkdirSync(OUT, { recursive: true });
const ok = (m) => console.log(`  ok  ${m}`);

const run = Date.now().toString().slice(-6);
const shopName = `Browser Test Prints ${run}`;
const ownerPhone = `98${run}${Math.floor(Math.random() * 90 + 10)}`;
const staffPhone = `97${run}${Math.floor(Math.random() * 90 + 10)}`;
const ownerPassword = `owner-pass-${run}`;
let shopId = null;

const browser = await chromium.launch({ executablePath: BROWSER, headless: !HEADED, slowMo: HEADED ? Number(process.env.SLOW_MO || 200) : 0 });
const admin = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const owner = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true })).newPage();
const staff = await (await browser.newContext({ viewport: { width: 1024, height: 768 } })).newPage();
const errors = [];
for (const p of [admin, owner, staff]) {
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
}

const cleanup = async () => {
  const shop = await prisma.shop.findFirst({ where: { name: shopName } });
  if (shop) {
    await prisma.shop.delete({ where: { id: shop.id } }).catch(() => undefined);
    await prisma.auditLog.deleteMany({ where: { shopId: shop.id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
};
const fail = async (err) => {
  console.error(`\nFAILED: ${err.message.split('\n')[0]}`);
  await admin.screenshot({ path: join(OUT, 'failure-admin.png'), fullPage: true }).catch(() => undefined);
  await owner.screenshot({ path: join(OUT, 'failure-admin-owner.png'), fullPage: true }).catch(() => undefined);
  await staff.screenshot({ path: join(OUT, 'failure-admin-staff.png'), fullPage: true }).catch(() => undefined);
  if (errors.length) console.error(errors.join('\n'));
  await browser.close();
  await cleanup();
  process.exit(1);
};
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);

const shopLogin = async (page, phone, password) => {
  await page.goto(`${WEB}/login`);
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
};

// 1. Sign up on a phone.
await owner.goto(`${WEB}/signup`);
await owner.getByLabel('Shop name').fill(shopName);
await owner.getByLabel(/^Address/).fill('Test Chowk, Kathmandu');
await owner.getByLabel('Your name').fill('Test Owner');
await owner.getByLabel('Mobile number').fill(ownerPhone);
await owner.locator('input[autocomplete="new-password"]').fill(ownerPassword);
await owner.getByRole('checkbox').check();
await owner.screenshot({ path: join(OUT, '20-signup.png'), fullPage: true });
await owner.getByRole('button', { name: 'Sign up' }).click();
await owner.getByText('Thanks, we have your sign-up').waitFor();
await owner.getByText(/Your shop page: .*\/s\/browser-test-prints-/).waitFor();
await owner.screenshot({ path: join(OUT, '21-signup-done.png'), fullPage: true });
ok('shop signed up; its page address is made from the name');

await shopLogin(owner, ownerPhone, ownerPassword);
await owner.getByText('waiting for approval').waitFor();
ok('owner cannot log in while pending, and is told why');

// 2. Admin logs in and sees the sign-up waiting.
await admin.goto(`${WEB}/admin`);
await admin.waitForURL('**/admin/login');
await admin.getByLabel('Email').fill(ADMIN_EMAIL);
await admin.getByLabel('Password').fill(ADMIN_PASSWORD);
await admin.getByRole('button', { name: 'Log in' }).click();
await admin.getByRole('heading', { name: 'Overview' }).waitFor();
await admin.getByRole('heading', { name: /waiting for approval/ }).waitFor();
await admin.getByText('Orders sent to print').first().waitFor();
await admin.screenshot({ path: join(OUT, '22-admin-overview.png'), fullPage: true });
ok('admin overview shows the waiting sign-up and charts');

await admin.getByRole('link', { name: 'Shops', exact: true }).click();
await admin.getByRole('button', { name: /^Waiting/ }).click();
await admin.getByRole('link', { name: shopName }).waitFor();
await admin.screenshot({ path: join(OUT, '23-admin-shops.png'), fullPage: true });
await admin.getByRole('link', { name: shopName }).click();
await admin.getByRole('heading', { name: shopName }).waitFor();
shopId = admin.url().split('/').pop();
await admin.screenshot({ path: join(OUT, '24-admin-shop-pending.png'), fullPage: true });

// 3. Approve.
await admin.getByRole('button', { name: 'Approve shop' }).click();
await admin.getByRole('button', { name: 'Suspend' }).waitFor();
await admin.getByText(/Runs until/).waitFor();
ok('approved; the trial started');

await shopLogin(owner, ownerPhone, ownerPassword);
await owner.getByText('Live', { exact: true }).waitFor();
ok('owner logs in after approval');

// 4. Admin adds a staff login; staff must choose their own password.
await admin.getByRole('button', { name: 'Add login' }).click();
const logins = admin.locator('section', { has: admin.getByRole('heading', { name: 'Logins', exact: true }) });
await logins.getByLabel('Name').fill('Test Staff');
await logins.getByLabel('Mobile number').fill(staffPhone);
await logins.getByRole('button', { name: 'Create' }).click();
const temp = (await logins.getByRole('status').locator('p.select-all').textContent()).trim();
await admin.screenshot({ path: join(OUT, '25-admin-temp-password.png'), fullPage: true });
await logins.getByRole('button', { name: 'Done' }).click();
ok('admin added a staff login with a one-time password');

await shopLogin(staff, staffPhone, temp);
await staff.waitForURL('**/dashboard/account?first=1');
await staff.getByLabel('Temporary password').fill(temp);
await staff.locator('input[autocomplete="new-password"]').nth(0).fill(`staff-pass-${run}`);
await staff.locator('input[autocomplete="new-password"]').nth(1).fill(`staff-pass-${run}`);
await staff.getByRole('button', { name: 'Change password' }).click();
await staff.getByText('Live', { exact: true }).waitFor();
ok('staff chose their own password and reached the board');

// 5. Notes and plan.
await admin.getByPlaceholder(/Payments received/).fill('Paid cash for the first month.');
await admin.getByRole('button', { name: 'Save notes' }).click();
await admin.locator('section', { has: admin.getByRole('heading', { name: 'Admin notes' }) }).getByText('Saved.').waitFor();
await admin.getByRole('combobox', { name: 'Plan', exact: true }).selectOption('monthly');
await admin.getByRole('button', { name: '30 days' }).click();
await admin.getByRole('button', { name: 'Save plan' }).click();
await admin.locator('section', { has: admin.getByRole('heading', { name: 'Plan', exact: true }) }).getByText('Saved.').waitFor();
ok('plan and notes saved');

// 6. Suspend: the owner's open board signs out with the reason.
await admin.getByRole('button', { name: 'Suspend' }).click();
await admin.getByLabel('Why is this shop suspended?').fill('Plan payment is overdue');
await admin.getByRole('button', { name: 'Suspend shop' }).click();
await admin.getByRole('button', { name: 'Reactivate' }).waitFor();
await admin.screenshot({ path: join(OUT, '26-admin-shop-suspended.png'), fullPage: true });
await owner.waitForURL('**/login', { timeout: 15_000 });
await owner.getByText('Plan payment is overdue').waitFor();
await owner.screenshot({ path: join(OUT, '27-owner-suspended.png'), fullPage: true });
ok('suspending signed the owner out, with the reason');

await admin.getByRole('button', { name: 'Reactivate' }).click();
await admin.getByRole('button', { name: 'Suspend' }).waitFor();
ok('reactivated');

// 7. The other admin pages.
await admin.getByRole('link', { name: 'See all' }).last().click();
await admin.getByText('Showing one shop').waitFor();
await admin.getByText('Shop suspended').first().waitFor();
await admin.screenshot({ path: join(OUT, '28-admin-activity.png'), fullPage: true });
await admin.getByRole('link', { name: 'System health' }).click();
await admin.getByText('Background worker').waitFor();
await admin.screenshot({ path: join(OUT, '29-admin-health.png'), fullPage: true });
await admin.getByRole('link', { name: 'Admins', exact: true }).click();
await admin.getByText('(you)').waitFor();
await admin.screenshot({ path: join(OUT, '30-admin-admins.png'), fullPage: true });
await admin.goto(`${WEB}/admin/account`);
await admin.getByRole('heading', { name: 'Change password' }).waitFor();
await admin.screenshot({ path: join(OUT, '31-admin-account.png'), fullPage: true });
ok('activity, health, admins and account pages open');

if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
await browser.close();
await cleanup();
console.log(`\nALL PASSED (screenshots in ${OUT})`);
