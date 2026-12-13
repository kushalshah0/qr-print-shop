import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

const run = promisify(execFile);

/** Messages shown to the customer. Plain, and say what to do next. */
export const MESSAGES = {
  encrypted: 'This PDF is locked with a password. Remove the password and upload it again.',
  brokenPdf: 'This PDF could not be opened. Save it again and upload it.',
  emptyPdf: 'This PDF has no pages.',
  brokenImage: 'This photo could not be opened. Take it again or pick another one.',
  unsupported: 'This file type is not supported yet. Upload a PDF, JPG, PNG or iPhone photo.',
  tooLarge: 'This file is over 25 MB. Upload a smaller file.',
  missing: 'The upload did not finish. Try uploading the file again.',
  notAPhoto: 'Both sides must be photos (JPG, PNG or iPhone photos). Take the photos again.',
} as const;

export class RejectFileError extends Error {}

export async function countPdfPages(pdf: Buffer): Promise<number> {
  let doc: PDFDocument;
  let count: number;
  try {
    // pdf-lib is compiled to ES5, so `instanceof EncryptedPDFError` is unreliable; check the flag instead.
    doc = await PDFDocument.load(pdf, { updateMetadata: false, ignoreEncryption: true });
    count = doc.getPageCount();
  } catch {
    throw new RejectFileError(MESSAGES.brokenPdf);
  }
  if (doc.isEncrypted) throw new RejectFileError(MESSAGES.encrypted);
  if (count < 1) throw new RejectFileError(MESSAGES.emptyPdf);
  return count;
}

const THUMB_SIZE = 320;

async function toThumbnail(image: Buffer): Promise<Buffer> {
  return sharp(image).rotate().resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
}

/**
 * First-page thumbnail via poppler's pdftoppm. Returns null if poppler is missing or the
 * page can't be rendered; a thumbnail is nice to have, never a reason to reject a file.
 */
export async function pdfThumbnail(pdf: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), 'qrprint-'));
  try {
    const input = join(dir, 'in.pdf');
    await writeFile(input, pdf);
    await run('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-png', '-scale-to', String(THUMB_SIZE * 2), input, join(dir, 'page')], {
      timeout: 20_000,
    });
    return await toThumbnail(await readFile(join(dir, 'page.png')));
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function photoThumbnail(image: Buffer): Promise<Buffer> {
  try {
    return await toThumbnail(image);
  } catch {
    throw new RejectFileError(MESSAGES.brokenImage);
  }
}

/** iPhone photos are converted to JPG so every printer and SumatraPDF can open them. */
export async function heicToJpeg(heic: Buffer): Promise<Buffer> {
  // heic-convert has no types and is pure JS (sharp's prebuilt libvips cannot decode HEVC).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const convert = require('heic-convert') as (opts: { buffer: Buffer; format: 'JPEG'; quality: number }) => Promise<ArrayBuffer>;
  try {
    return Buffer.from(await convert({ buffer: heic, format: 'JPEG', quality: 0.92 }));
  } catch {
    throw new RejectFileError(MESSAGES.brokenImage);
  }
}
