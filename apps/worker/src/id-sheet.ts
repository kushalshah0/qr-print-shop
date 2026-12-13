import { type CardInfo, idSheet, type IdDoc, type PaperSize, printedSize, type Quad, quadAspect, type Rect, warp } from '@qrprint/shared';
import { PDFDocument, rgb } from 'pdf-lib';
import sharp from 'sharp';
import { MESSAGES, RejectFileError } from './inspect';

const PT_PER_MM = 72 / 25.4;
const PX_PER_MM = 300 / 25.4;
/** Big enough for a 300 dpi half page; phone photos are scaled down to this first to keep the warp fast. */
const MAX_SOURCE_PX = 3200;
const PREVIEW_HEIGHT = 320;
const CUT_GREY = 0.62;

interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

/** The photo upright (EXIF), as raw RGB. */
async function rawPhoto(image: Buffer): Promise<Raw> {
  try {
    const { data, info } = await sharp(image, { failOn: 'none' })
      .rotate()
      .resize(MAX_SOURCE_PX, MAX_SOURCE_PX, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    throw new RejectFileError(MESSAGES.brokenImage);
  }
}

/** One side: straightened, levels stretched and slightly sharpened, like a good photocopy. */
async function side(image: Buffer, corners: Quad, doc: IdDoc, paper: PaperSize): Promise<{ jpeg: Buffer; size: { w: number; h: number } }> {
  const src = await rawPhoto(image);
  const size = printedSize(doc, quadAspect(corners, src.width / src.height), paper);
  const w = Math.round(size.w * PX_PER_MM);
  const h = Math.round(size.h * PX_PER_MM);
  const jpeg = await sharp(Buffer.from(warp({ ...src, channels: 3 }, corners, w, h).buffer), { raw: { width: w, height: h, channels: 3 } })
    .normalise({ lower: 1, upper: 99 })
    .sharpen({ sigma: 0.8 })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { jpeg, size };
}

export interface BuiltIdSheet {
  pdf: Buffer;
  preview: Buffer;
}

/** Front on the top half, back on the bottom half of an exact page of the chosen paper, printed at real size. */
export async function buildIdSheet(front: Buffer, back: Buffer, info: CardInfo, paper: PaperSize = 'A4'): Promise<BuiltIdSheet> {
  const f = await side(front, info.front, info.doc, paper);
  const b = await side(back, info.back, info.doc, paper);
  const sheet = idSheet(info.doc, f.size, b.size, paper);

  const doc = await PDFDocument.create();
  doc.setProducer('QR Print');
  doc.setCreator('QR Print');
  const pageH = sheet.page.h * PT_PER_MM;
  const page = doc.addPage([sheet.page.w * PT_PER_MM, pageH]);
  const draw = async (jpeg: Buffer, r: Rect) =>
    page.drawImage(await doc.embedJpg(jpeg), { x: r.x * PT_PER_MM, y: pageH - (r.y + r.h) * PT_PER_MM, width: r.w * PT_PER_MM, height: r.h * PT_PER_MM });
  await draw(f.jpeg, sheet.front);
  await draw(b.jpeg, sheet.back);
  for (const l of sheet.cutLines) {
    page.drawLine({
      start: { x: l.x1 * PT_PER_MM, y: pageH - l.y1 * PT_PER_MM },
      end: { x: l.x2 * PT_PER_MM, y: pageH - l.y2 * PT_PER_MM },
      thickness: 0.4,
      color: rgb(CUT_GREY, CUT_GREY, CUT_GREY),
      dashArray: [4, 4],
    });
  }
  const pdf = Buffer.from(await doc.save());

  const scale = PREVIEW_HEIGHT / sheet.page.h;
  const width = Math.round(sheet.page.w * scale);
  const small = (jpeg: Buffer, r: Rect) =>
    sharp(jpeg)
      .resize(Math.max(1, Math.round(r.w * scale)), Math.max(1, Math.round(r.h * scale)), { fit: 'fill' })
      .jpeg({ quality: 80 })
      .toBuffer();
  const preview = await sharp({ create: { width, height: PREVIEW_HEIGHT, channels: 3, background: '#ffffff' } })
    .composite([
      { input: await small(f.jpeg, sheet.front), left: Math.round(sheet.front.x * scale), top: Math.round(sheet.front.y * scale) },
      { input: await small(b.jpeg, sheet.back), left: Math.round(sheet.back.x * scale), top: Math.round(sheet.back.y * scale) },
    ])
    .jpeg({ quality: 75 })
    .toBuffer();
  return { pdf, preview };
}
