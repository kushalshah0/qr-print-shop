import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { detectColourPages } from './inspect';

type Page = 'text' | 'chart' | 'links' | 'logo' | 'scan' | 'photo';

/** A report: body text on every page, plus what each page is about. */
async function report(pages: Page[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const photo = await doc.embedJpg(
    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#3a7bd5' } })
      .composite([{ input: Buffer.from('<svg width="64" height="48"><rect x="20" y="10" width="30" height="30" fill="#e0532f"/></svg>') }])
      .jpeg()
      .toBuffer(),
  );
  // A scanned page: off-white paper with a slight yellow cast and grey "ink".
  const scan = await doc.embedJpg(
    await sharp({ create: { width: 120, height: 170, channels: 3, background: '#f2eedf' } })
      .composite([{ input: Buffer.from('<svg width="120" height="170"><rect x="10" y="20" width="100" height="4" fill="#4a4a48"/><rect x="10" y="40" width="90" height="4" fill="#4a4a48"/></svg>') }])
      .jpeg()
      .toBuffer(),
  );
  for (const kind of pages) {
    const page = doc.addPage([595, 842]);
    for (let y = 760; y > 80; y -= 18) page.drawText('The quick brown fox jumps over the lazy dog again and again.', { x: 60, y, size: 11, font });
    if (kind === 'chart') {
      page.drawRectangle({ x: 80, y: 300, width: 120, height: 250, color: rgb(0.85, 0.2, 0.2) });
      page.drawRectangle({ x: 230, y: 300, width: 120, height: 180, color: rgb(0.2, 0.5, 0.9) });
      page.drawRectangle({ x: 380, y: 300, width: 120, height: 120, color: rgb(0.2, 0.7, 0.3) });
    }
    if (kind === 'photo') page.drawImage(photo, { x: 100, y: 350, width: 400, height: 300 });
    if (kind === 'links') for (let y = 700; y > 600; y -= 18) page.drawText('https://example.com/source', { x: 60, y, size: 11, font, color: rgb(0, 0, 0.9) });
    if (kind === 'logo') page.drawRectangle({ x: 500, y: 790, width: 30, height: 30, color: rgb(0.8, 0.1, 0.1) });
    if (kind === 'scan') page.drawImage(scan, { x: 0, y: 0, width: 595, height: 842 });
  }
  return Buffer.from(await doc.save());
}

describe('detectColourPages', () => {
  it('finds the charts and photos in a black-and-white report', async () => {
    const pdf = await report(['text', 'chart', 'text', 'links', 'photo', 'logo', 'scan']);
    expect(await detectColourPages(pdf, 7)).toEqual([2, 5]);
  });

  it('finds none in a plain report', async () => {
    expect(await detectColourPages(await report(['text', 'text']), 2)).toEqual([]);
  });

  it('skips long documents', async () => {
    expect(await detectColourPages(await report(['text']), 301)).toBeNull();
  });

  it('gives up quietly on a broken file', async () => {
    expect(await detectColourPages(Buffer.from('%PDF-1.4 nonsense'), 2)).toBeNull();
  });
});
