import { describe, expect, it } from 'vitest';
import { applyHomography, homography, idSheet, printedSize, quadAspect, quadError, type Quad } from './id-card';

const square: Quad = [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]];

describe('quadError', () => {
  it('accepts a clockwise outline', () => expect(quadError(square)).toBeNull());
  it('refuses crossed, reversed, outside and tiny outlines', () => {
    expect(quadError([[0.1, 0.2], [0.9, 0.8], [0.9, 0.2], [0.1, 0.8]])).toMatch(/cross/);
    expect(quadError([[0.1, 0.2], [0.1, 0.8], [0.9, 0.8], [0.9, 0.2]])).toMatch(/order/);
    expect(quadError([[0.1, 0.2], [1.5, 0.2], [0.9, 0.8], [0.1, 0.8]])).toMatch(/inside/);
    expect(quadError([[0.5, 0.5], [0.52, 0.5], [0.52, 0.52], [0.5, 0.52]])).toMatch(/closer/);
  });
});

describe('sizes', () => {
  it('prints a card at ID-1 size, turned when photographed upright', () => {
    expect(printedSize('card', 1.6)).toEqual({ w: 85.6, h: 54 });
    expect(printedSize('card', 0.6)).toEqual({ w: 54, h: 85.6 });
  });
  it('keeps a paper document in shape inside half a page', () => {
    const s = printedSize('paper', 1.5);
    expect(s.w / s.h).toBeCloseTo(1.5);
    expect(s.w).toBeLessThanOrEqual(190);
    expect(s.h).toBeLessThanOrEqual(128.5);
  });
  it('measures the outline in the photo', () => {
    // A 4:3 photo; the outline covers 80 % × 60 %: (0.8 × 4) / (0.6 × 3)
    expect(quadAspect(square, 4 / 3)).toBeCloseTo((0.8 * 4) / (0.6 * 3));
  });
});

describe('idSheet', () => {
  it('puts the front in the top half and the back in the bottom half, with outlines for cards', () => {
    const s = idSheet('card', { w: 85.6, h: 54 }, { w: 85.6, h: 54 });
    expect(s.front.y + s.front.h).toBeLessThan(148.5);
    expect(s.back.y).toBeGreaterThan(148.5);
    expect(s.front.x).toBeCloseTo((210 - 85.6) / 2);
    expect(s.cutLines).toHaveLength(8);
    expect(idSheet('paper', { w: 100, h: 70 }, { w: 100, h: 70 }).cutLines).toHaveLength(0);
  });
});

describe('homography', () => {
  it('maps the four corners exactly, and a skewed outline onto a rectangle', () => {
    const from: Quad = [[120, 80], [900, 140], [860, 620], [90, 560]];
    const to: Quad = [[0, 0], [1011, 0], [1011, 638], [0, 638]];
    const h = homography(from, to);
    for (let i = 0; i < 4; i++) {
      const [x, y] = applyHomography(h, from[i]![0], from[i]![1]);
      expect(x).toBeCloseTo(to[i]![0], 6);
      expect(y).toBeCloseTo(to[i]![1], 6);
    }
  });
});

describe('other paper sizes', () => {
  it('places an ID copy on A3, cards still at real size, paper documents larger', () => {
    const s = idSheet('card', { w: 85.6, h: 54 }, { w: 85.6, h: 54 }, 'A3');
    expect(s.page).toEqual({ w: 297, h: 420 });
    expect(s.back.y).toBeGreaterThan(210);
    expect(printedSize('paper', 1.5, 'A3').w).toBeGreaterThan(printedSize('paper', 1.5, 'A4').w);
  });
});
