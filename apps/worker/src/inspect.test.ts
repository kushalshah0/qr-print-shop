import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { countPdfPages, MESSAGES, pdfThumbnail, photoThumbnail, RejectFileError } from './inspect';
import { sniffType } from './sniff';

async function makePdf(pages: number, opts: { classicTrailer?: boolean } = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]).drawText(`Page ${i + 1}`, { x: 50, y: 780, size: 24 });
  return Buffer.from(await doc.save({ useObjectStreams: !opts.classicTrailer }));
}

/** pdf-lib refuses documents whose trailer has /Encrypt, the same as a password-protected file. */
async function makeEncryptedPdf(): Promise<Buffer> {
  const text = (await makePdf(1, { classicTrailer: true })).toString('latin1');
  return Buffer.from(text.replace(/trailer\s*<<\s*/, (m) => `${m}/Encrypt << /Filter /Standard /V 2 /R 3 >>\n`), 'latin1');
}

describe('sniffType', () => {
  it('detects by content, not name', async () => {
    expect(sniffType(await makePdf(1))).toBe('pdf');
    expect(sniffType(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).jpeg().toBuffer())).toBe('jpeg');
    expect(sniffType(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer())).toBe('png');
    expect(sniffType(Buffer.from('PK\x03\x04 docx inside'))).toBe('unknown');
    expect(sniffType(Buffer.from('<html>%PDF-'.padStart(2000, ' ')))).toBe('unknown');
  });
  it('detects HEIC from the ftyp box', () => {
    const ftyp = (major: string, ...compat: string[]) => {
      const size = 16 + compat.length * 4;
      const b = Buffer.alloc(size);
      b.writeUInt32BE(size, 0);
      b.write('ftyp', 4, 'latin1');
      b.write(major, 8, 'latin1');
      compat.forEach((c, i) => b.write(c, 16 + i * 4, 'latin1'));
      return b;
    };
    expect(sniffType(ftyp('heic', 'mif1', 'heic'))).toBe('heic');
    expect(sniffType(ftyp('mif1', 'mif1', 'heic'))).toBe('heic');
    expect(sniffType(ftyp('avif', 'mif1', 'avif'))).toBe('unknown');
    expect(sniffType(ftyp('isom', 'mp41'))).toBe('unknown');
  });
});

describe('countPdfPages', () => {
  it('counts pages', async () => {
    expect(await countPdfPages(await makePdf(1))).toBe(1);
    expect(await countPdfPages(await makePdf(12))).toBe(12);
  });
  it('rejects encrypted PDFs with a clear message', async () => {
    await expect(countPdfPages(await makeEncryptedPdf())).rejects.toThrow(MESSAGES.encrypted);
  });
  it('rejects damaged PDFs', async () => {
    await expect(countPdfPages(Buffer.from('%PDF-1.7\nnot really a pdf'))).rejects.toBeInstanceOf(RejectFileError);
  });
});

describe('thumbnails', () => {
  it('makes a small JPEG from a photo', async () => {
    const photo = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: '#0A7C8C' } }).jpeg().toBuffer();
    const meta = await sharp(await photoThumbnail(photo)).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width!, meta.height!)).toBe(320);
  });
  it('rejects a broken photo', async () => {
    await expect(photoThumbnail(Buffer.from([0xff, 0xd8, 0xff, 0, 1, 2]))).rejects.toThrow(MESSAGES.brokenImage);
  });
  it('renders the first PDF page when poppler is installed', async () => {
    const thumb = await pdfThumbnail(await makePdf(2));
    if (thumb) expect((await sharp(thumb).metadata()).format).toBe('jpeg');
  });
});
