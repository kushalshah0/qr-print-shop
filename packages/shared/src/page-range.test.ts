import { describe, expect, it } from 'vitest';
import { countPagesInRange, formatPageList, PageRangeError, parsePageRange } from './page-range';

describe('parsePageRange', () => {
  it('selects every page when empty', () => {
    expect(parsePageRange('', 3)).toEqual([1, 2, 3]);
    expect(parsePageRange(null, 2)).toEqual([1, 2]);
    expect(parsePageRange('  ', 1)).toEqual([1]);
  });
  it('parses single pages and ranges', () => {
    expect(parsePageRange('1-3, 5', 10)).toEqual([1, 2, 3, 5]);
    expect(parsePageRange('2', 4)).toEqual([2]);
  });
  it('supports open-ended ranges', () => {
    expect(parsePageRange('8-', 10)).toEqual([8, 9, 10]);
    expect(parsePageRange('-2', 10)).toEqual([1, 2]);
  });
  it('de-duplicates overlaps', () => {
    expect(countPagesInRange('1-4,3-5,5', 10)).toBe(5);
  });
  it('ignores empty parts', () => {
    expect(parsePageRange('1,,3,', 3)).toEqual([1, 3]);
  });
  it('rejects pages past the end', () => {
    expect(() => parsePageRange('5', 4)).toThrow(PageRangeError);
    expect(() => parsePageRange('3-9', 4)).toThrow(/4 pages/);
  });
  it('rejects backwards ranges, zero and junk', () => {
    expect(() => parsePageRange('5-2', 9)).toThrow(/backwards/);
    expect(() => parsePageRange('0', 9)).toThrow(PageRangeError);
    expect(() => parsePageRange('a-b', 9)).toThrow(PageRangeError);
    expect(() => parsePageRange('-', 9)).toThrow(PageRangeError);
    expect(() => parsePageRange(',', 9)).toThrow(/at least one/);
  });
  it('rejects documents with no pages', () => {
    expect(() => parsePageRange('', 0)).toThrow(PageRangeError);
  });
});

describe('formatPageList', () => {
  it('compacts runs', () => {
    expect(formatPageList([1, 2, 3, 5, 7, 8])).toBe('1-3,5,7-8');
    expect(formatPageList([4])).toBe('4');
    expect(formatPageList([3, 1, 2, 2])).toBe('1-3');
  });
});
