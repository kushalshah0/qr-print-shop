import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildSheet } from './sheet';

/** A 1200 × 1600 portrait photo with a dark "face" in the upper middle. */
async function portrait(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600"><rect width="1200" height="1600" fill="#9cc"/><circle cx="600" cy="600" r="300" fill="#a52"/><rect x="300" y="1000" width="600" height="600" fill="#236"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

describe('buildSheet', () => {
  it('builds one exact A4 page for a passport sheet, with a preview', async () => {
    const { pdf, preview } = await buildSheet(await portrait(), 'passport', 8);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBeCloseTo(595.28, 1);
    expect(height).toBeCloseTo(841.89, 1);
    const meta = await sharp(preview).metadata();
    expect(meta.height).toBe(320);
    expect(meta.width).toBe(226);
    if (process.env.SHEET_OUT) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(`${process.env.SHEET_OUT}/passport.pdf`, pdf);
      await writeFile(`${process.env.SHEET_OUT}/passport.jpg`, preview);
    }
  });
  it('builds a two-up page from a turned photo', async () => {
    const { pdf, preview } = await buildSheet(await portrait(), 'n_up', 2);
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    if (process.env.SHEET_OUT) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(`${process.env.SHEET_OUT}/twoup.jpg`, preview);
      await writeFile(`${process.env.SHEET_OUT}/twoup.pdf`, pdf);
      await writeFile(`${process.env.SHEET_OUT}/fourup.pdf`, (await buildSheet(await portrait(), 'n_up', 4)).pdf);
    }
  });
});
