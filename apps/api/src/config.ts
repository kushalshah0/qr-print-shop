function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.API_PORT || 4000),
  jwtSecret: required('JWT_SECRET'),
  /** Comma-separated origins allowed to call the API from a browser. */
  webOrigins: (process.env.WEB_ORIGIN || 'http://localhost:3000').split(',').map((s) => s.trim()),
  /** Public base URL of the web app, printed on the shop's QR poster. */
  webUrl: (process.env.WEB_URL || (process.env.WEB_ORIGIN || 'http://localhost:3000').split(',')[0]).replace(/\/$/, ''),
  /** Dev-only helpers such as simulating a print without the Windows agent. */
  devRoutes: process.env.ENABLE_DEV_ROUTES === 'true' && process.env.NODE_ENV !== 'production',
  isProduction: process.env.NODE_ENV === 'production',
  /** Abuse limits beyond the per-IP throttles (see ShopLimits). */
  limits: {
    ordersPerShopHour: Number(process.env.LIMIT_ORDERS_PER_SHOP_HOUR || 300),
    uploadsPerShopHour: Number(process.env.LIMIT_UPLOADS_PER_SHOP_HOUR || 2000),
    streamsPerIp: Number(process.env.LIMIT_STREAMS_PER_IP || 60),
    /** Shop sign-ups per IP every 10 minutes. */
    signupsPerIp: Number(process.env.LIMIT_SIGNUPS_PER_IP || 3),
  },
  /** Web push "ready" alerts; off when the keys are not set. */
  vapid:
    process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY
      ? { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY, subject: process.env.VAPID_SUBJECT || 'https://qrprint.example' }
      : null,
};
