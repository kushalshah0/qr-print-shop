/**
 * Rules for shop sign-up, logins and plans. No zod here: the browser imports this file
 * (`@qrprint/shared/accounts`) for live checks on the sign-up form.
 */

/** A shop's web address: /s/<slug>. */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
/** Words that would read like part of the site, not a shop. */
export const RESERVED_SLUGS = new Set(['admin', 'api', 'dashboard', 'signup', 'login', 'privacy', 'terms', 'help', 'support', 'new', 'shop', 'shops']);

/** "Sharma Photocopy & Print, Baneshwor" → "sharma-photocopy-print-baneshwor". */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '') // accents split off by NFKD
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/**
 * Addresses to try for a new shop, best first: the name, then the name with -2, -3, ...
 * A name that makes no usable address (too short, reserved, not in Latin letters) becomes "print-shop".
 */
export function slugCandidates(name: string, count = 20): string[] {
  let base = slugify(name);
  if (slugError(base)) base = 'print-shop';
  return [base, ...Array.from({ length: count - 1 }, (_, i) => `${base.slice(0, 40 - String(i + 2).length - 1).replace(/-+$/, '')}-${i + 2}`)];
}

/** Plain-language problem with a slug, or null if it can be used. */
export function slugError(slug: string): string | null {
  if (slug.length < 3) return 'Use at least 3 letters or digits.';
  if (slug.length > 40) return 'Use at most 40 characters.';
  if (!SLUG_PATTERN.test(slug)) return 'Use lowercase letters, digits and dashes, not starting or ending with a dash.';
  if (RESERVED_SLUGS.has(slug)) return 'That address is reserved. Try your shop name.';
  return null;
}

/** Nepal mobile numbers: 10 digits starting with 9. Spaces and dashes are ignored. */
export const MOBILE_PATTERN = /^9\d{9}$/;
export const normalizePhone = (phone: string) => phone.replace(/[\s-]/g, '');

export const MIN_PASSWORD_LENGTH = 8;

/** Plain-language problem with a new password, or null. */
export function passwordError(password: string, phone?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 200) return 'Use at most 200 characters.';
  if (/^\d+$/.test(password)) return 'Use some letters too, not only digits.';
  if (phone && password.includes(normalizePhone(phone))) return 'Do not use your phone number in the password.';
  return null;
}

/** Subscription plans. "free" is for pilot shops the admin chooses not to charge. */
export const PLANS = ['trial', 'monthly', 'yearly', 'free'] as const;
export type Plan = (typeof PLANS)[number];
export const TRIAL_DAYS = 30;

export const SHOP_STATUSES = ['pending', 'active', 'suspended', 'rejected'] as const;
export type ShopStatus = (typeof SHOP_STATUSES)[number];

/** How a plan stands on a date: no expiry, fine, expiring within 7 days, or expired. */
export function planState(plan: string, expiresAt: Date | string | null, now = new Date()): 'none' | 'ok' | 'expiring' | 'expired' {
  if (plan === 'free' || !expiresAt) return 'none';
  const left = new Date(expiresAt).getTime() - now.getTime();
  if (left <= 0) return 'expired';
  return left <= 7 * 86_400_000 ? 'expiring' : 'ok';
}
