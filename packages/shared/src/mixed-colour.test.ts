import { describe, expect, it } from 'vitest';
import { splitColour } from './mixed-colour';
import { priceFile } from './price';

describe('splitColour', () => {
  it('sends the colour pages to the colour printer and the rest to B/W', () => {
    expect(splitColour(null, '5, 12', 20, 'single')).toEqual({
      colourPages: [5, 12],
      colourPrint: [5, 12],
      bwPrint: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20],
    });
  });
  it('moves the whole sheet when double-sided', () => {
    const s = splitColour(null, '5, 8', 10, 'double');
    expect(s.colourPrint).toEqual([5, 6, 7, 8]);
    expect(s.bwPrint).toEqual([1, 2, 3, 4, 9, 10]);
    expect(s.colourPages).toEqual([5, 8]);
  });
  it('pairs sheets in print order within a page range', () => {
    // Printing 2-9: sheets are 2+3, 4+5, 6+7, 8+9.
    expect(splitColour('2-9', '4', 10, 'double').colourPrint).toEqual([4, 5]);
  });
  it('refuses colour pages outside the range, all colour, and nonsense', () => {
    expect(() => splitColour('1-3', '7', 10, 'single')).toThrow('None of these');
    expect(() => splitColour('1-2', '1-2', 10, 'single')).toThrow('Choose Colour');
    expect(() => splitColour(null, '1, 3', 4, 'double')).toThrow('Every sheet');
    expect(() => splitColour(null, 'abc', 4, 'single')).toThrow();
  });
});

describe('mixed price', () => {
  const rule = (colorMode: 'bw' | 'color', sides: 'single' | 'double', p: number) => ({ colorMode, sides, paperSize: 'A4' as const, layout: 'fit' as const, pricePerPagePaisa: p, minOrderPaisa: 0 });
  const rules = [rule('bw', 'single', 200), rule('color', 'single', 1000), rule('bw', 'double', 150), rule('color', 'double', 800)];
  it('charges colour pages at the colour rate and the rest at the B/W rate', () => {
    const p = priceFile(rules, { pageCount: 60, copies: 2, colorMode: 'bw', sides: 'single', colorPages: '5,12,18-20' });
    expect(p.colourPages).toBe(5);
    expect(p.pricePaisa).toBe((5 * 1000 + 55 * 200) * 2);
  });
  it('charges the B/W side of a colour sheet as B/W', () => {
    expect(priceFile(rules, { pageCount: 10, copies: 1, colorMode: 'bw', sides: 'double', colorPages: '5' }).pricePaisa).toBe(800 + 9 * 150);
  });
});
