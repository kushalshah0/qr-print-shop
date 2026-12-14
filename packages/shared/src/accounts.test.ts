import { describe, expect, it } from 'vitest';
import { passwordError, planState, slugCandidates, slugError, slugify } from './accounts';
import { adminShopStatusSchema, changePasswordSchema, shopUserCreateSchema, signupSchema } from './schemas';

describe('slugify', () => {
  it('turns a shop name into a web address', () => {
    expect(slugify('Sharma Photocopy & Print, Baneshwor')).toBe('sharma-photocopy-print-baneshwor');
    expect(slugify('  Café Prints!! ')).toBe('cafe-prints');
    expect(slugify('A'.repeat(60))).toHaveLength(40);
    expect(slugify('Print ' + 'x'.repeat(33) + ' -- end')).not.toMatch(/-$/);
  });
});

describe('slugCandidates', () => {
  it('starts from the name, then numbers it', () => {
    expect(slugCandidates('New Lumbini Books & Stationery', 3)).toEqual(['new-lumbini-books-stationery', 'new-lumbini-books-stationery-2', 'new-lumbini-books-stationery-3']);
    for (const c of slugCandidates('A'.repeat(60), 12)) expect(slugError(c)).toBeNull();
  });
  it('falls back when the name makes no usable address', () => {
    expect(slugCandidates('लुम्बिनी', 2)).toEqual(['print-shop', 'print-shop-2']);
    expect(slugCandidates('Login', 1)).toEqual(['print-shop']);
  });
});

describe('slugError', () => {
  it('accepts normal slugs and explains the rest', () => {
    expect(slugError('sharma-photocopy')).toBeNull();
    expect(slugError('ab')).toMatch(/at least 3/);
    expect(slugError('-abc')).toMatch(/dash/);
    expect(slugError('Abc')).toMatch(/lowercase/);
    expect(slugError('admin')).toMatch(/reserved/);
  });
});

describe('passwordError', () => {
  it('needs 8 characters, not only digits, without the phone number', () => {
    expect(passwordError('short1')).toMatch(/at least 8/);
    expect(passwordError('12345678')).toMatch(/letters/);
    expect(passwordError('x9800000000y', '980 000 0000')).toMatch(/phone/);
    expect(passwordError('blue-printer-42')).toBeNull();
  });
});

describe('planState', () => {
  const now = new Date('2027-01-10T00:00:00Z');
  it('reads expiry against today', () => {
    expect(planState('free', null, now)).toBe('none');
    expect(planState('monthly', '2027-02-10', now)).toBe('ok');
    expect(planState('trial', '2027-01-15', now)).toBe('expiring');
    expect(planState('trial', '2027-01-09', now)).toBe('expired');
  });
});

describe('signupSchema', () => {
  const ok = { shopName: 'Sharma Photocopy', address: 'Baneshwor', ownerName: 'Ram', phone: '980-000 0001', password: 'blue-printer-42', acceptTerms: true };
  it('normalises the phone', () => {
    expect(signupSchema.parse(ok).phone).toBe('9800000001');
  });
  it('rejects bad phones, weak passwords and unaccepted terms', () => {
    const issues = (x: object) => signupSchema.safeParse({ ...ok, ...x }).error?.issues.map((i) => i.path.join('.'));
    expect(issues({ phone: '01-4000000' })).toContain('phone');
    expect(issues({ password: '12345678' })).toContain('password');
    expect(issues({ password: 'pw9800000001' })).toContain('password');
    expect(issues({ acceptTerms: false })).toContain('acceptTerms');
  });
});

describe('account schemas', () => {
  it('needs a new password that differs from the current one', () => {
    expect(changePasswordSchema.safeParse({ currentPassword: 'blue-printer-42', newPassword: 'blue-printer-42' }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'green-toner-7' }).success).toBe(true);
  });
  it('defaults new logins to staff', () => {
    expect(shopUserCreateSchema.parse({ phone: '9811111111', name: 'Sita' }).role).toBe('staff');
  });
  it('needs a reason to reject or suspend', () => {
    expect(adminShopStatusSchema.safeParse({ action: 'suspend' }).success).toBe(false);
    expect(adminShopStatusSchema.safeParse({ action: 'suspend', reason: 'Unpaid since March' }).success).toBe(true);
    expect(adminShopStatusSchema.safeParse({ action: 'approve' }).success).toBe(true);
  });
});
