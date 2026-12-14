import { randomBytes } from 'node:crypto';
import { fileKeys, notifyOrderChanged, OrderFile, PrismaClient, recalculateOrder, Storage, storageKeys } from '@qrprint/db';
import { type CardInfo, formatPageList, MAX_FILE_BYTES } from '@qrprint/shared';
import { countPdfPages, detectColourPages, heicToJpeg, MESSAGES, pdfThumbnail, photoThumbnail, RejectFileError } from './inspect';
import { buildIdSheet } from './id-sheet';
import { buildSheet } from './sheet';
import { sniffType } from './sniff';

export interface Deps {
  db: PrismaClient;
  storage: Storage;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * Count pages, make a thumbnail, convert HEIC, then price the order. PDFs and photos on `fit`
 * print as they came; a photo with a layout (passport sheet, two-up) is placed on an A4 PDF.
 * Runs again whenever the customer changes a photo's layout.
 */
export async function processFile({ db, storage, log }: Deps, fileId: string): Promise<void> {
  const file = await db.orderFile.findUnique({ where: { id: fileId } });
  if (!file || file.status !== 'processing' || !file.storageKey) {
    log('skip: file not waiting for processing', { fileId, status: file?.status });
    return;
  }
  if (file.layout === 'id_card') return processIdCard({ db, storage, log }, file);
  const key = file.storageKey;
  const createdKeys: string[] = [];

  try {
    const head = await storage.head(key);
    if (!head) throw new RejectFileError(MESSAGES.missing);
    // A signed PUT URL cannot cap the size, so the real size is checked here.
    if (head.size > MAX_FILE_BYTES) throw new RejectFileError(MESSAGES.tooLarge);

    const body = await storage.getBuffer(key);
    const type = sniffType(body.subarray(0, 1024));

    let kind: 'pdf' | 'photo';
    let pageCount: number;
    let printKey = key;
    let thumb: Buffer | null;
    let thumbnailKey: string | null = null;
    let image: Buffer | null = null;
    let detectedColorPages: string | null = null;

    switch (type) {
      case 'pdf': {
        kind = 'pdf';
        pageCount = await countPdfPages(body);
        thumb = await pdfThumbnail(body);
        const colour = pageCount > 1 ? await detectColourPages(body, pageCount) : null;
        detectedColorPages = colour ? formatPageList(colour) : null;
        break;
      }
      case 'jpeg':
      case 'png':
        kind = 'photo';
        pageCount = 1;
        image = body;
        thumb = await photoThumbnail(body);
        break;
      case 'heic': {
        kind = 'photo';
        pageCount = 1;
        image = await heicToJpeg(body);
        printKey = storageKeys.print(file.orderId, file.id, 'jpg');
        thumb = await photoThumbnail(image);
        break;
      }
      default:
        throw new RejectFileError(MESSAGES.unsupported);
    }

    // A photo layout (passport sheet, two-up): the agent prints the built A4 page instead of the photo.
    const layout = kind === 'photo' ? file.layout : 'fit';
    if (image && layout !== 'fit') {
      const sheet = await buildSheet(image, layout, file.perPage);
      const tag = randomBytes(6).toString('hex');
      printKey = storageKeys.sheet(file.orderId, file.id, tag);
      thumbnailKey = storageKeys.sheetPreview(file.orderId, file.id, tag);
      await storage.put(printKey, sheet.pdf, 'application/pdf');
      createdKeys.push(printKey);
      await storage.put(thumbnailKey, sheet.preview, 'image/jpeg');
      createdKeys.push(thumbnailKey);
    } else {
      if (printKey !== key) {
        await storage.put(printKey, image!, 'image/jpeg');
        createdKeys.push(printKey);
      }
      if (thumb) {
        thumbnailKey = storageKeys.thumbnail(file.orderId, file.id);
        await storage.put(thumbnailKey, thumb, 'image/jpeg');
        createdKeys.push(thumbnailKey);
      }
    }

    // Save only if the customer hasn't changed the layout while this ran; a newer job builds that one.
    const saved = await db.$transaction(async (tx) => {
      const { count } = await tx.orderFile.updateMany({
        where: { id: file.id, status: 'processing', layout: file.layout, perPage: file.perPage },
        // A photo has no page range.
        data: {
          kind,
          pageCount,
          printKey,
          thumbnailKey,
          status: 'processed',
          errorMessage: null,
          ...(kind === 'photo' ? { pageRange: null } : { detectedColorPages }),
        },
      });
      if (count === 1) await recalculateOrder(tx, file.orderId);
      return count === 1;
    });
    if (!saved) {
      // Only this build's own sheet; print.jpg and thumb.jpg have fixed names the newer build may be using.
      await storage.deleteMany(createdKeys.filter((k) => k.includes('/sheet-'))).catch(() => undefined);
      log('skip: layout changed while building', { fileId });
      return;
    }
    // The previous build's sheet and preview, if this replaced one.
    const stale = [file.printKey, file.thumbnailKey].filter((k): k is string => !!k && k !== key && k !== printKey && k !== thumbnailKey);
    await storage.deleteMany(stale).catch(() => undefined);
    await notifyOrderChanged(db, file.orderId);
    log('processed', { fileId, kind, pageCount, type, layout });
  } catch (err) {
    if (!(err instanceof RejectFileError)) {
      await storage.deleteMany(createdKeys).catch(() => undefined);
      throw err; // let pg-boss retry
    }
    await db.orderFile.update({
      where: { id: file.id },
      data: { status: 'rejected', errorMessage: err.message, billablePages: 0, pricePaisa: 0 },
    });
    await recalculateOrder(db, file.orderId);
    await notifyOrderChanged(db, file.orderId);
    // Rejected uploads are not kept.
    await storage.deleteMany([key, ...createdKeys]).catch(() => undefined);
    log('rejected', { fileId, reason: err.message });
  }
}

/** An upload as a JPEG or PNG the page builder can read (iPhone photos converted). */
async function photoBytes(storage: Storage, key: string): Promise<Buffer> {
  const head = await storage.head(key);
  if (!head) throw new RejectFileError(MESSAGES.missing);
  if (head.size > MAX_FILE_BYTES) throw new RejectFileError(MESSAGES.tooLarge);
  const body = await storage.getBuffer(key);
  const type = sniffType(body.subarray(0, 1024));
  if (type === 'jpeg' || type === 'png') return body;
  if (type === 'heic') return heicToJpeg(body);
  throw new RejectFileError(MESSAGES.notAPhoto);
}

/** ID card copy: straighten the front and back and put them on one A4 page. Built once; nothing about it changes later. */
async function processIdCard({ db, storage, log }: Deps, file: OrderFile): Promise<void> {
  const createdKeys: string[] = [];
  try {
    const info = file.cardInfo as unknown as CardInfo | null;
    if (!info || !file.storageKey || !file.backKey) throw new RejectFileError(MESSAGES.missing);
    const [front, back] = await Promise.all([photoBytes(storage, file.storageKey), photoBytes(storage, file.backKey)]);
    const sheet = await buildIdSheet(front, back, info, file.paperSize);
    const tag = randomBytes(6).toString('hex');
    const printKey = storageKeys.sheet(file.orderId, file.id, tag);
    const thumbnailKey = storageKeys.sheetPreview(file.orderId, file.id, tag);
    await storage.put(printKey, sheet.pdf, 'application/pdf');
    createdKeys.push(printKey);
    await storage.put(thumbnailKey, sheet.preview, 'image/jpeg');
    createdKeys.push(thumbnailKey);

    const saved = await db.$transaction(async (tx) => {
      // Only if the paper wasn't changed meanwhile; a newer job builds that one.
      const { count } = await tx.orderFile.updateMany({
        where: { id: file.id, status: 'processing', paperSize: file.paperSize },
        data: { kind: 'id_card', pageCount: 1, printKey, thumbnailKey, pageRange: null, status: 'processed', errorMessage: null },
      });
      if (count === 1) await recalculateOrder(tx, file.orderId);
      return count === 1;
    });
    if (!saved) {
      await storage.deleteMany(createdKeys).catch(() => undefined);
      log('skip: ID card no longer waiting', { fileId: file.id });
      return;
    }
    // The page this replaced, after a paper change.
    await storage.deleteMany([file.printKey, file.thumbnailKey].filter((k): k is string => !!k && k !== printKey && k !== thumbnailKey)).catch(() => undefined);
    await notifyOrderChanged(db, file.orderId);
    log('processed', { fileId: file.id, kind: 'id_card', doc: info.doc });
  } catch (err) {
    if (!(err instanceof RejectFileError)) {
      await storage.deleteMany(createdKeys).catch(() => undefined);
      throw err;
    }
    await db.orderFile.update({ where: { id: file.id }, data: { status: 'rejected', errorMessage: err.message, billablePages: 0, pricePaisa: 0 } });
    await recalculateOrder(db, file.orderId);
    await notifyOrderChanged(db, file.orderId);
    await storage.deleteMany([...fileKeys(file), ...createdKeys]).catch(() => undefined);
    log('rejected', { fileId: file.id, reason: err.message });
  }
}
