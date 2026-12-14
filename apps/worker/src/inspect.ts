import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** Pages above this aren't checked for colour; the customer types them. */
export const COLOUR_CHECK_MAX_PAGES = 300;
/** How far apart red, green and blue must be for a pixel to count as colour (not grey, not a paper tint). */
const CHROMA = 60;
/** Share of a page that must be colour: a chart or photo yes; a few blue links or a small logo no. */
const COLOUR_SHARE = 0.01;

/** Is this rendered page in colour? */
export async function isColourPage(png: Buffer): Promise<boolean> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let coloured = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    if (Math.max(r, g, b) - Math.min(r, g, b) > CHROMA) coloured++;
  }
  return coloured > info.width * info.height * COLOUR_SHARE;
}

/**
 * The pages with real colour on them (charts, photos), rendered small with poppler. Null when the
 * PDF is too long or can't be rendered: finding colour pages is a help, never a reason to reject a file.
 */
export async function detectColourPages(pdf: Buffer, pageCount: number): Promise<number[] | null> {
  if (pageCount > COLOUR_CHECK_MAX_PAGES) return null;
  const dir = await mkdtemp(join(tmpdir(), 'qrprint-colour-'));
  try {
    const input = join(dir, 'in.pdf');
    await writeFile(input, pdf);
    await run('pdftoppm', ['-r', '20', '-png', input, join(dir, 'p')], { timeout: 60_000 });
    const files = (await readdir(dir)).filter((f) => f.startsWith('p-') && f.endsWith('.png'));
    const pages: number[] = [];
    for (const f of files) {
      const page = Number(f.slice(2, -4));
      if (await isColourPage(await readFile(join(dir, f)))) pages.push(page);
    }
    return pages.sort((a, b) => a - b);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
