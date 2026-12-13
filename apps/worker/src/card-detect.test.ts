import { DETECT_SIZE, detectCard, type Quad } from '@qrprint/shared';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cardPhoto } from './id-sheet.test';

/** Run the phone's detector on a photo, as the browser would (scaled down, RGBA). */
async function detect(photo: Buffer) {
  const { data, info } = await sharp(photo).resize(DETECT_SIZE, DETECT_SIZE, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { ...detectCard(new Uint8ClampedArray(data), info.width, info.height), aspect: info.width / info.height };
}

/**
 * The worst corner's distance from the truth, as a fraction of the photo's height. The detector
 * starts from the top-left corner on screen, which for a card turned sideways is another corner
 * of the card (the customer turns it with "Turn"), so any cyclic order counts.
 */
const worst = (a: Quad, b: Quad, aspect: number) =>
  Math.min(...[0, 1, 2, 3].map((s) => Math.max(...a.map((p, i) => Math.hypot((p[0] - b[(i + s) % 4]![0]) * aspect, p[1] - b[(i + s) % 4]![1])))));

describe('detectCard', () => {
  for (const deg of [0, 12, -25, 40, -80]) {
    it(`finds a card turned ${deg}°`, async () => {
      const { photo, corners } = await cardPhoto('X', deg);
      const r = await detect(photo);
      expect(r.found).toBe(true);
      expect(worst(r.corners, corners, r.aspect)).toBeLessThan(0.025);
    });
  }
  it('gives up on a photo with nothing in it', async () => {
    const blank = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#f0f0f0' } }).jpeg().toBuffer();
    expect((await detect(blank)).found).toBe(false);
  });
});
