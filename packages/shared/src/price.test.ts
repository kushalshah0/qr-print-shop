import { describe, expect, it } from 'vitest';
import { formatRupees, orderTotal, priceFile, PricingError, PriceRule, shopMinOrder } from './price';

const rules: PriceRule[] = [
  { colorMode: 'bw', sides: 'single', paperSize: 'A4', layout: 'fit', pricePerPagePaisa: 200, minOrderPaisa: 1000 },
  { colorMode: 'bw', sides: 'double', paperSize: 'A4', layout: 'fit', pricePerPagePaisa: 150, minOrderPaisa: 1000 },
  { colorMode: 'color', sides: 'single', paperSize: 'A4', layout: 'fit', pricePerPagePaisa: 1000, minOrderPaisa: 1000 },
];

describe('priceFile', () => {
  it('multiplies pages in range by copies by rate', () => {
    expect(priceFile(rules, { pageCount: 12, copies: 1, colorMode: 'bw', sides: 'single' })).toEqual({
      billablePages: 12,
      ratePaisa: 200,
      pricePaisa: 2400,
      colourPages: 0,
    });
    expect(priceFile(rules, { pageCount: 10, pageRange: '1-3', copies: 2, colorMode: 'color', sides: 'single' }).pricePaisa).toBe(6000);
  });
  it('uses the per-side rate for double-sided', () => {
    expect(priceFile(rules, { pageCount: 4, copies: 1, colorMode: 'bw', sides: 'double' }).pricePaisa).toBe(600);
  });
  it('throws when the shop has no rule', () => {
    expect(() => priceFile(rules, { pageCount: 1, copies: 1, colorMode: 'color', sides: 'double' })).toThrow(PricingError);
  });
  it('rejects bad copies', () => {
    expect(() => priceFile(rules, { pageCount: 1, copies: 0, colorMode: 'bw', sides: 'single' })).toThrow(/Copies/);
    expect(() => priceFile(rules, { pageCount: 1, copies: 1.5, colorMode: 'bw', sides: 'single' })).toThrow(/Copies/);
  });
  it('rejects fractional rates', () => {
    const bad = [{ ...rules[0], pricePerPagePaisa: 1.5 }];
    expect(() => priceFile(bad, { pageCount: 1, copies: 1, colorMode: 'bw', sides: 'single' })).toThrow(PricingError);
  });
});

describe('orderTotal', () => {
  it('raises to the minimum order', () => {
    expect(orderTotal([200, 300], 1000)).toEqual({ subtotalPaisa: 500, minOrderPaisa: 1000, totalPaisa: 1000 });
  });
  it('keeps totals above the minimum', () => {
    expect(orderTotal([2400, 6000], 1000).totalPaisa).toBe(8400);
  });
  it('is zero with no files', () => {
    expect(orderTotal([], 1000).totalPaisa).toBe(0);
  });
  it('picks the shop minimum from rules', () => {
    expect(shopMinOrder(rules)).toBe(1000);
    expect(shopMinOrder([])).toBe(0);
  });
});

describe('formatRupees', () => {
  it('formats paisa', () => {
    expect(formatRupees(2400)).toBe('Rs 24');
    expect(formatRupees(2450)).toBe('Rs 24.50');
    expect(formatRupees(5)).toBe('Rs 0.05');
    expect(formatRupees(12000000)).toBe('Rs 1,20,000');
  });
});

describe('layout prices', () => {
  const rules = [
    { colorMode: 'color' as const, sides: 'single' as const, paperSize: 'A4' as const, layout: 'fit' as const, pricePerPagePaisa: 1000, minOrderPaisa: 0 },
    { colorMode: 'color' as const, sides: 'single' as const, paperSize: 'A4' as const, layout: 'passport' as const, pricePerPagePaisa: 5000, minOrderPaisa: 0 },
  ];
  it('prices a passport sheet with its own rate and a two-up page as a normal page', () => {
    expect(priceFile(rules, { pageCount: 1, copies: 2, colorMode: 'color', sides: 'single', layout: 'passport' }).pricePaisa).toBe(10000);
    expect(priceFile(rules, { pageCount: 1, copies: 1, colorMode: 'color', sides: 'single', layout: 'n_up' }).pricePaisa).toBe(1000);
  });
  it('says when the shop has no price for a layout', () => {
    expect(() => priceFile(rules, { pageCount: 1, copies: 1, colorMode: 'bw', sides: 'single', layout: 'passport' })).toThrow('does not print B/W passport');
  });
});

describe('ID card copy price', () => {
  const page = { colorMode: 'bw' as const, sides: 'single' as const, paperSize: 'A4' as const, layout: 'fit' as const, pricePerPagePaisa: 200, minOrderPaisa: 0 };
  it('costs one page unless the shop sets its own price', () => {
    expect(priceFile([page], { pageCount: 1, copies: 3, colorMode: 'bw', sides: 'single', layout: 'id_card' }).pricePaisa).toBe(600);
    const own = { ...page, layout: 'id_card' as const, pricePerPagePaisa: 1000 };
    expect(priceFile([page, own], { pageCount: 1, copies: 1, colorMode: 'bw', sides: 'single', layout: 'id_card' }).pricePaisa).toBe(1000);
  });
});
