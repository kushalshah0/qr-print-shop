import { describe, expect, it } from 'vitest';
import { A4_MM, containRect, LAYOUT_MARGIN_MM, perPageError, pricingLayout, sheetFor } from './layouts';

const inside = (r: { x: number; y: number; w: number; h: number }) =>
  r.x >= LAYOUT_MARGIN_MM - 1e-9 && r.y >= LAYOUT_MARGIN_MM - 1e-9 && r.x + r.w <= A4_MM.w - LAYOUT_MARGIN_MM + 1e-9 && r.y + r.h <= A4_MM.h - LAYOUT_MARGIN_MM + 1e-9;

describe('passport sheet', () => {
  it('places 35 × 45 mm photos five to a row, inside the margins', () => {
    const s = sheetFor('passport', 8, 0.75);
    expect(s.slots).toHaveLength(8);
    expect(s.slots.every((p) => p.w === 35 && p.h === 45 && p.crop && !p.rotate)).toBe(true);
    expect(s.slots.every(inside)).toBe(true);
    expect(new Set(s.slots.slice(0, 5).map((p) => p.y)).size).toBe(1);
    expect(s.slots[5]!.y).toBeGreaterThan(s.slots[0]!.y + 45);
    expect(s.cutLines).toHaveLength(8 * 4);
  });
  it('fits 25 on a full sheet without overlaps', () => {
    const s = sheetFor('passport', 25, 1);
    expect(s.slots).toHaveLength(25);
    expect(s.slots.every(inside)).toBe(true);
    for (const a of s.slots) for (const b of s.slots) {
      if (a === b) continue;
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      expect(overlap).toBe(false);
    }
  });
});

describe('two-up and four-up', () => {
  it('turns a portrait photo sideways in a half page', () => {
    const s = sheetFor('n_up', 2, 3 / 4);
    expect(s.slots).toHaveLength(2);
    expect(s.slots.every((p) => p.rotate)).toBe(true);
    expect(s.slots.every(inside)).toBe(true);
    expect(s.cutLines).toHaveLength(1);
  });
  it('keeps a portrait photo upright in a quarter page', () => {
    const s = sheetFor('n_up', 4, 3 / 4);
    expect(s.slots).toHaveLength(4);
    expect(s.slots.every((p) => !p.rotate)).toBe(true);
    expect(s.slots.every(inside)).toBe(true);
    expect(s.cutLines).toHaveLength(2);
  });
  it('keeps the photo shape', () => {
    const slot = containRect({ x: 0, y: 0, w: 100, h: 100 }, 2);
    expect(slot.w / slot.h).toBeCloseTo(2);
    expect(slot.w).toBe(100);
    expect(slot.y).toBe(25);
  });
});

describe('rules', () => {
  it('checks photos per page', () => {
    expect(perPageError('passport', 8)).toBeNull();
    expect(perPageError('passport', 7)).toMatch(/Choose/);
    expect(perPageError('n_up', 4)).toBeNull();
    expect(perPageError('n_up', 3)).toMatch(/2 or 4/);
    expect(perPageError('fit', null)).toBeNull();
    expect(perPageError('fit', 2)).not.toBeNull();
  });
  it('prices two-up pages as normal pages', () => {
    expect(pricingLayout('n_up')).toBe('fit');
    expect(pricingLayout('passport')).toBe('passport');
  });
  it('refuses a photo with no size', () => {
    expect(() => sheetFor('n_up', 2, 0)).toThrow();
  });
});
