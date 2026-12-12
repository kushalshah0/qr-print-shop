/** Unbiased random integer in [0, max) using Web Crypto, available in Node 22 and browsers. */
function randomInt(max: number): number {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  do {
    globalThis.crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return buf[0] % max;
}

// No I, O, Q or S: they read like 1, 0 and 5 across a counter.
const LETTERS = 'ABCDEFGHJKLMNPRTUVWXYZ';

/** A short code like "K7-42", read aloud at the counter. Uniqueness among a shop's active orders is checked by the API. */
export function generatePickupCode(rand: (max: number) => number = randomInt): string {
  const letter = LETTERS[rand(LETTERS.length)];
  const digit = rand(10);
  const tail = String(rand(100)).padStart(2, '0');
  return `${letter}${digit}-${tail}`;
}

export const PICKUP_CODE_PATTERN = /^[A-Z][0-9]-[0-9]{2}$/;
