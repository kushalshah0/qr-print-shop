/**
 * Local seed: one shop, its owner login, price rules and one payment QR image.
 * Safe to run more than once.
 */
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import { prisma } from './client';
import { Storage, storageKeys } from './storage';

const SHOP_SLUG = process.env.SEED_SHOP_SLUG || 'sharma-photocopy';
const OWNER_PHONE = process.env.SEED_OWNER_PHONE || '9800000000';
const OWNER_PASSWORD = process.env.SEED_OWNER_PASSWORD || 'print1234';
// Local only: production is never seeded; its first admin comes from `admin.js create-admin`.
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'admin-print-1234';

async function main(): Promise<void> {
  const shop = await prisma.shop.upsert({
    where: { slug: SHOP_SLUG },
    update: {},
    create: {
      slug: SHOP_SLUG,
      name: 'Sharma Photocopy',
      address: 'Baneshwor, Kathmandu',
      phone: '01-4000000',
      plan: 'trial',
      planExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      allowPayAtPickup: true,
      payAtPickupLimitPaisa: 10000,
    },
  });

  await prisma.shopUser.upsert({
    where: { phone: OWNER_PHONE },
    update: {},
    create: {
      shopId: shop.id,
      phone: OWNER_PHONE,
      name: 'Ram Sharma',
      role: 'owner',
      passwordHash: await bcrypt.hash(OWNER_PASSWORD, 10),
    },
  });

  // Rs 2 B/W, Rs 1.50 B/W double-sided per side, Rs 10 colour, Rs 8 colour double-sided; Rs 10 minimum.
  const rates = [
    { colorMode: 'bw', sides: 'single', pricePerPagePaisa: 200 },
    { colorMode: 'bw', sides: 'double', pricePerPagePaisa: 150 },
    { colorMode: 'color', sides: 'single', pricePerPagePaisa: 1000 },
    { colorMode: 'color', sides: 'double', pricePerPagePaisa: 800 },
  ] as const;
  for (const r of rates) {
    await prisma.priceRule.upsert({
      where: {
        shopId_colorMode_sides_paperSize_layout: { shopId: shop.id, colorMode: r.colorMode, sides: r.sides, paperSize: 'A4', layout: 'fit' },
      },
      update: {},
      create: { shopId: shop.id, ...r, paperSize: 'A4', layout: 'fit', minOrderPaisa: 1000 },
    });
  }

  const existingQr = await prisma.shopQrCode.findFirst({ where: { shopId: shop.id } });
  if (!existingQr) {
    const storage = new Storage();
    const qr = await prisma.shopQrCode.create({ data: { shopId: shop.id, label: 'Fonepay', imageKey: 'pending' } });
    const key = storageKeys.shopQr(shop.id, qr.id, 'png');
    // A stand-in for the shop's real static payment QR.
    const png = await QRCode.toBuffer('fonepay://demo/sharma-photocopy', { width: 512, margin: 2 });
    await storage.put(key, png, 'image/png');
    await prisma.shopQrCode.update({ where: { id: qr.id }, data: { imageKey: key } });
  }

  await prisma.adminUser.upsert({
    where: { email: ADMIN_EMAIL },
    update: {},
    create: { email: ADMIN_EMAIL, name: 'Local admin', passwordHash: await bcrypt.hash(ADMIN_PASSWORD, 10) },
  });

  console.log(`Seeded shop "${shop.name}" at /s/${shop.slug}. Owner login: ${OWNER_PHONE} / ${OWNER_PASSWORD}`);
  console.log(`Admin login at /admin: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
