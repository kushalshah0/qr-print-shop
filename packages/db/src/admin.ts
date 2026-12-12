/**
 * Server-side admin commands. Shops normally sign up at /signup and are approved in /admin;
 * these cover the first admin account and emergencies. Run where DATABASE_URL is set:
 *
 *   node packages/db/dist/admin.js create-admin <email> "<name>"
 *   node packages/db/dist/admin.js reset-admin-password <email>
 *   node packages/db/dist/admin.js create-shop <slug> "<Shop name>" <owner phone> ["<owner name>"]
 *   node packages/db/dist/admin.js add-user <slug> <phone> ["<name>"] [--owner]
 *   node packages/db/dist/admin.js reset-password <phone>
 *   node packages/db/dist/admin.js list
 *
 * In production: docker compose -f infra/docker-compose.prod.yml --env-file .env.production \
 *   run --rm api node packages/db/dist/admin.js list
 *
 * New logins get a random password, printed once and changed at the first login.
 * A shop made here is active at once (no approval step), with the default prices, and closed
 * for orders until the owner has checked prices and uploaded a payment QR in Settings.
 */
import { MOBILE_PATTERN as PHONE, slugError, TRIAL_DAYS } from '@qrprint/shared';
import { prisma } from './client';
import { hashPassword, newPassword } from './passwords';

/** Starting prices for every new shop: B/W Rs 2 / Rs 1.50, colour Rs 10 / Rs 8 (per side), Rs 10 minimum. */
export const DEFAULT_RATES = [
  { colorMode: 'bw', sides: 'single', pricePerPagePaisa: 200 },
  { colorMode: 'bw', sides: 'double', pricePerPagePaisa: 150 },
  { colorMode: 'color', sides: 'single', pricePerPagePaisa: 1000 },
  { colorMode: 'color', sides: 'double', pricePerPagePaisa: 800 },
] as const;
export const DEFAULT_MIN_ORDER_PAISA = 1000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const audit = (action: string, data: { shopId?: string; targetType?: string; targetId?: string; details?: object }) =>
  prisma.auditLog.create({ data: { actor: 'cli', actorName: 'Server command', action, ...data } });

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function checkPhone(phone: string | undefined): string {
  if (!phone || !PHONE.test(phone)) fail(`Phone must be a 10-digit mobile number starting with 9 (got "${phone ?? ''}").`);
  return phone;
}

async function createShop(slug: string | undefined, name: string | undefined, phone: string | undefined, ownerName = '') {
  const slugProblem = slug ? slugError(slug) : 'Give a slug.';
  if (slugProblem) fail(`Slug: ${slugProblem} It becomes /s/<slug>, e.g. "sharma-photocopy".`);
  if (!name?.trim()) fail('Give the shop name in quotes.');
  checkPhone(phone);
  if (await prisma.shop.findUnique({ where: { slug } })) fail(`A shop with slug "${slug}" already exists.`);
  if (await prisma.shopUser.findUnique({ where: { phone } })) fail(`${phone} already logs in to a shop. Each phone has one login.`);

  const password = newPassword();
  const passwordHash = await hashPassword(password);
  const shop = await prisma.$transaction(async (tx) => {
    const shop = await tx.shop.create({
      data: {
        slug: slug!,
        name: name.trim(),
        status: 'active',
        activatedAt: new Date(),
        isOpen: false,
        plan: 'trial',
        planExpiresAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
      },
    });
    await tx.priceRule.createMany({ data: DEFAULT_RATES.map((r) => ({ shopId: shop.id, ...r, paperSize: 'A4', layout: 'fit', minOrderPaisa: DEFAULT_MIN_ORDER_PAISA })) });
    await tx.shopUser.create({ data: { shopId: shop.id, phone: phone!, name: ownerName, role: 'owner', passwordHash, mustChangePassword: true } });
    return shop;
  });
  await audit('shop.created', { shopId: shop.id, targetType: 'shop', targetId: shop.id, details: { slug: shop.slug, ownerPhone: phone } });
  console.log(`Created "${shop.name}" at /s/${shop.slug} (closed for orders until the owner opens it).`);
  console.log(`Owner login: ${phone} / ${password}  (must be changed at the first login)`);
  console.log('Next: log in, check Settings > Prices, upload the payment QR, pair the shop PC, then switch on "Taking orders".');
}

async function addUser(slug: string | undefined, phone: string | undefined, rest: string[]) {
  const shop = slug ? await prisma.shop.findUnique({ where: { slug } }) : null;
  if (!shop) fail(`No shop with slug "${slug ?? ''}".`);
  checkPhone(phone);
  if (await prisma.shopUser.findUnique({ where: { phone } })) fail(`${phone} already logs in to a shop.`);
  const owner = rest.includes('--owner');
  const name = rest.find((a) => !a.startsWith('--')) ?? '';
  const password = newPassword();
  const user = await prisma.shopUser.create({
    data: { shopId: shop.id, phone: phone!, name, role: owner ? 'owner' : 'staff', passwordHash: await hashPassword(password), mustChangePassword: true },
  });
  await audit('user.created', { shopId: shop.id, targetType: 'shop_user', targetId: user.id, details: { phone, role: user.role } });
  console.log(`Added ${owner ? 'owner' : 'staff'} ${phone} to "${shop.name}". Password: ${password}  (must be changed at the first login)`);
}

async function resetPassword(phone: string | undefined) {
  checkPhone(phone);
  const user = await prisma.shopUser.findUnique({ where: { phone }, include: { shop: true } });
  if (!user) fail(`No login with phone ${phone}.`);
  const password = newPassword();
  await prisma.shopUser.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(password), mustChangePassword: true, tokenVersion: { increment: 1 } },
  });
  await audit('user.password_reset', { shopId: user.shopId, targetType: 'shop_user', targetId: user.id, details: { phone } });
  console.log(`New password for ${phone} (${user.shop.name}): ${password}  (must be changed at the next login)`);
  console.log('Open sessions of this login end within 30 seconds (a running API re-checks logins every 30 s).');
}

async function createAdmin(email: string | undefined, name = '') {
  const e = email?.trim().toLowerCase();
  if (!e || !EMAIL.test(e)) fail('Give an email address, e.g. create-admin ops@example.com "Kushal".');
  if (await prisma.adminUser.findUnique({ where: { email: e } })) fail(`${e} is already an admin. Use reset-admin-password.`);
  const password = newPassword(14);
  const admin = await prisma.adminUser.create({ data: { email: e, name, passwordHash: await hashPassword(password), mustChangePassword: true } });
  await audit('admin.created', { targetType: 'admin', targetId: admin.id, details: { email: e } });
  console.log(`Admin ${e} created. Password: ${password}  (must be changed at the first login at /admin)`);
}

async function resetAdminPassword(email: string | undefined) {
  const admin = email ? await prisma.adminUser.findUnique({ where: { email: email.trim().toLowerCase() } }) : null;
  if (!admin) fail(`No admin with email "${email ?? ''}".`);
  const password = newPassword(14);
  await prisma.adminUser.update({
    where: { id: admin.id },
    data: { passwordHash: await hashPassword(password), mustChangePassword: true, tokenVersion: { increment: 1 }, disabledAt: null },
  });
  await audit('admin.password_reset', { targetType: 'admin', targetId: admin.id, details: { email: admin.email } });
  console.log(`New password for ${admin.email}: ${password}  (must be changed at the next login; the login is turned on if it was off)`);
}

async function list() {
  const shops = await prisma.shop.findMany({
    orderBy: { createdAt: 'asc' },
    include: { users: { select: { phone: true, role: true } }, _count: { select: { orders: true, agents: { where: { revokedAt: null } } } } },
  });
  for (const s of shops) {
    const users = s.users.map((u) => `${u.phone}${u.role === 'owner' ? ' (owner)' : ''}`).join(', ');
    console.log(`${s.slug.padEnd(24)} ${s.name.padEnd(28)} ${s.status.padEnd(9)} ${s.isOpen ? 'open  ' : 'closed'}  ${String(s._count.orders).padStart(5)} orders  ${s._count.agents} PC(s)  ${users}`);
  }
  if (!shops.length) console.log('No shops yet. They sign up at /signup, or add one with create-shop.');
  const admins = await prisma.adminUser.findMany({ orderBy: { createdAt: 'asc' } });
  console.log(`\nAdmins: ${admins.map((a) => `${a.email}${a.disabledAt ? ' (off)' : ''}`).join(', ') || 'none yet (create-admin)'}`);
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'create-admin':
      return createAdmin(args[0], args[1]);
    case 'reset-admin-password':
      return resetAdminPassword(args[0]);
    case 'create-shop':
      return createShop(args[0], args[1], args[2], args[3]);
    case 'add-user':
      return addUser(args[0], args[1], args.slice(2));
    case 'reset-password':
      return resetPassword(args[0]);
    case 'list':
      return list();
    default:
      fail(
        [
          'Usage: admin.js <command>',
          '  create-admin <email> ["<name>"]',
          '  reset-admin-password <email>',
          '  create-shop <slug> "<name>" <owner phone> ["<owner name>"]',
          '  add-user <slug> <phone> ["<name>"] [--owner]',
          '  reset-password <phone>',
          '  list',
        ].join('\n'),
      );
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
