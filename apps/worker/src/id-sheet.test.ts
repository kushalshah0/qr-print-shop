import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { Quad } from '@qrprint/shared';
import { warp } from '@qrprint/shared';
import { buildIdSheet } from './id-sheet';

/** A card turned by `deg` on a brown table; returns the photo and the card's corners (0..1). */
export async function cardPhoto(label: string, deg: number): Promise<{ photo: Buffer; corners: Quad }> {
  const cw = 856;
  const ch = 540;
  const card = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}"><rect width="${cw}" height="${ch}" rx="30" fill="#f4f1e6"/><rect x="40" y="40" width="200" height="250" fill="#5d6b78"/><text x="280" y="110" font-size="56" font-family="sans-serif" fill="#17212B">${label}</text><rect x="280" y="160" width="500" height="22" fill="#c2306b"/><rect x="280" y="220" width="420" height="22" fill="#17212B"/><rect x="40" y="380" width="776" height="110" fill="#0a7c8c"/></svg>`,
  );
  const W = 1600;
  const H = 1200;
  const rad = (deg * Math.PI) / 180;
  const cx = W / 2;
  const cy = H / 2;
  const turned = await sharp(card).rotate(deg, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const m = await sharp(turned).metadata();
  const photo = await sharp({ create: { width: W, height: H, channels: 3, background: '#8a5a3c' } })
    .composite([{ input: turned, left: Math.round(cx - m.width! / 2), top: Math.round(cy - m.height! / 2) }])
    .jpeg({ quality: 90 })
    .toBuffer();
  const pt = (x: number, y: number): [number, number] => {
    const dx = x - cw / 2;
    const dy = y - ch / 2;
    return [(cx + dx * Math.cos(rad) - dy * Math.sin(rad)) / W, (cy + dx * Math.sin(rad) + dy * Math.cos(rad)) / H];
  };
  return { photo, corners: [pt(0, 0), pt(cw, 0), pt(cw, ch), pt(0, ch)] };
}

describe('warp', () => {
  it('maps the outlined corners to the output corners', () => {
    // 3 × 2 source: red top left, blue bottom right.
    const src = { data: Buffer.from([255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255]), width: 3, height: 2, channels: 3 as const };
    const out = warp(src, [[0, 0], [1, 0], [1, 1], [0, 1]], 3, 2);
    expect([...out.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect([...out.subarray(15, 18)]).toEqual([0, 0, 255]);
  });
  it('builds an A3 page when A3 is chosen', async () => {
    const front = await cardPhoto('FRONT', 5);
    const { pdf } = await buildIdSheet(front.photo, front.photo, { doc: 'paper', front: front.corners, back: front.corners }, 'A3');
    expect((await PDFDocument.load(pdf)).getPage(0).getSize().width).toBeCloseTo(841.89, 1);
  }, 30_000);
});

describe('buildIdSheet', () => {
  it('puts a straightened front and back on one A4 page', async () => {
    const front = await cardPhoto('FRONT', 12);
    const back = await cardPhoto('BACK', -8);
    const { pdf, preview } = await buildIdSheet(front.photo, back.photo, { doc: 'card', front: front.corners, back: back.corners });
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getSize().width).toBeCloseTo(595.28, 1);
    expect((await sharp(preview).metadata()).height).toBe(320);
    if (process.env.SHEET_OUT) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(`${process.env.SHEET_OUT}/id.pdf`, pdf);
      await writeFile(`${process.env.SHEET_OUT}/id-front-photo.jpg`, front.photo);
    }
  });
});
