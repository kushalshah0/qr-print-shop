import { type Layout, type Line, sheetFor, type Slot } from '@qrprint/shared';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { MESSAGES, RejectFileError } from './inspect';

const PT_PER_MM = 72 / 25.4;
/** Photos are placed at 300 dpi: sharp on paper, and a full passport sheet stays a few MB. */
const DPI = 300;
const PX_PER_MM = DPI / 25.4;
/** The preview fits the same 320 px box as the other thumbnails. */
const PREVIEW_HEIGHT = 320;
const CUT_GREY = 0.62;

export interface BuiltSheet {
  pdf: Buffer;
  preview: Buffer;
}

/** The photo turned upright (EXIF), on white where it was transparent. */
async function upright(image: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  try {
    const { data, info } = await sharp(image, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 95 }).toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    throw new RejectFileError(MESSAGES.brokenImage);
  }
}

/** The pixels for one slot: cropped to fill it (passport) or the whole photo, turned if the slot says so. */
async function slotImage(photo: Buffer, slot: Slot, pxPerMm: number, quality: number): Promise<Buffer> {
  const w = Math.max(1, Math.round(slot.w * pxPerMm));
  const h = Math.max(1, Math.round(slot.h * pxPerMm));
  let img = sharp(photo);
  if (slot.rotate) img = sharp(await img.rotate(90).toBuffer());
  img = slot.crop
    ? // `attention` keeps the face in a passport crop instead of the exact centre.
      img.resize(w, h, { fit: 'cover', position: sharp.strategy.attention })
    : img.resize(w, h, { fit: 'fill' });
  return img.jpeg({ quality }).toBuffer();
}

/** Every slot in a layout has the same size and turn, so one image is embedded once and drawn many times. */
function sameShape(slots: Slot[]): boolean {
  const a = slots[0]!;
  return slots.every((s) => Math.abs(s.w - a.w) < 1e-6 && Math.abs(s.h - a.h) < 1e-6 && s.rotate === a.rotate && s.crop === a.crop);
}

function cutLinesSvg(lines: Line[], width: number, height: number, scale: number, dashed: boolean): Buffer {
  const dash = dashed ? ' stroke-dasharray="3 3"' : '';
  const grey = Math.round(CUT_GREY * 255);
  const body = lines
    .map((l) => `<line x1="${l.x1 * scale}" y1="${l.y1 * scale}" x2="${l.x2 * scale}" y2="${l.y2 * scale}" stroke="rgb(${grey},${grey},${grey})" stroke-width="0.6"${dash}/>`)
    .join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
}

/**
 * A photo layout as an exact A4 PDF (printed at real size) and a small preview of the page.
 * Passport photos get a cutting outline each; two-up and four-up pages get dashed lines between the copies.
 */
export async function buildSheet(image: Buffer, layout: Layout, perPage: number | null): Promise<BuiltSheet> {
  const photo = await upright(image);
  const sheet = sheetFor(layout, perPage, photo.width / photo.height);
  if (sheet.slots.length === 0 || !sameShape(sheet.slots)) throw new Error('A layout needs slots of one size.');
  const dashed = layout === 'n_up';

  // The PDF.
  const doc = await PDFDocument.create();
  doc.setProducer('QR Print');
  doc.setCreator('QR Print');
  const pageH = sheet.page.h * PT_PER_MM;
  const page = doc.addPage([sheet.page.w * PT_PER_MM, pageH]);
  const embedded = await doc.embedJpg(await slotImage(photo.data, sheet.slots[0]!, PX_PER_MM, 92));
  for (const s of sheet.slots) {
    page.drawImage(embedded, { x: s.x * PT_PER_MM, y: pageH - (s.y + s.h) * PT_PER_MM, width: s.w * PT_PER_MM, height: s.h * PT_PER_MM });
  }
  for (const l of sheet.cutLines) {
    page.drawLine({
      start: { x: l.x1 * PT_PER_MM, y: pageH - l.y1 * PT_PER_MM },
      end: { x: l.x2 * PT_PER_MM, y: pageH - l.y2 * PT_PER_MM },
      thickness: 0.4,
      color: rgb(CUT_GREY, CUT_GREY, CUT_GREY),
      ...(dashed ? { dashArray: [4, 4] } : {}),
    });
  }
  const pdf = Buffer.from(await doc.save());

  // The preview, drawn from the same geometry.
  const scale = PREVIEW_HEIGHT / sheet.page.h;
  const width = Math.round(sheet.page.w * scale);
  const small = await slotImage(photo.data, sheet.slots[0]!, scale, 80);
  const preview = await sharp({ create: { width, height: PREVIEW_HEIGHT, channels: 3, background: '#ffffff' } })
    .composite([
      ...sheet.slots.map((s) => ({ input: small, left: Math.round(s.x * scale), top: Math.round(s.y * scale) })),
      { input: cutLinesSvg(sheet.cutLines, width, PREVIEW_HEIGHT, scale, dashed), left: 0, top: 0 },
    ])
    .jpeg({ quality: 75 })
    .toBuffer();

  return { pdf, preview };
}
