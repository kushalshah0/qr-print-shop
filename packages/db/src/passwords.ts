import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

// No 0/O, 1/l/I: easy to read out over the counter or the phone.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A random temporary password, shown once; the user must change it at the next login. */
export function newPassword(length = 10): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export const hashPassword = (password: string) => bcrypt.hash(password, 10);
export const checkPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

/** Compared against when a login is unknown, so response time doesn't reveal which logins exist. */
export const DUMMY_PASSWORD_HASH = bcrypt.hashSync('not-a-real-password', 10);
