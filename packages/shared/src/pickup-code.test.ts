import { describe, expect, it } from 'vitest';
import { generatePickupCode, PICKUP_CODE_PATTERN } from './pickup-code';

describe('generatePickupCode', () => {
  it('matches the K7-42 shape', () => {
    for (let i = 0; i < 200; i++) expect(generatePickupCode()).toMatch(PICKUP_CODE_PATTERN);
  });
  it('is deterministic with a fixed source', () => {
    expect(generatePickupCode(() => 7)).toBe('H7-07');
  });
});
