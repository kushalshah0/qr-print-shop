import { notifyOrderChanged, PrismaClient, recalculateOrder, Storage, storageKeys } from '@qrprint/db';
import { MAX_FILE_BYTES } from '@qrprint/shared';
import { countPdfPages, heicToJpeg, MESSAGES, pdfThumbnail, photoThumbnail, RejectFileError } from './inspect';
import { sniffType } from './sniff';

export interface Deps {
  db: PrismaClient;
  storage: Storage;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * Count pages, make a thumbnail, convert HEIC, then price the order.
 * Files are printed as they came: nothing is redrawn or compressed.
 */
export async function processFile({ db, storage, log }: Deps, fileId: string): Promise<void> {
  const file = await db.orderFile.findUnique({ where: { id: fileId } });
  if (!file || file.status !== 'processing' || !file.storageKey) {
    log('skip: file not waiting for processing', { fileId, status: file?.status });
    return;
  }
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

    switch (type) {
      case 'pdf':
        kind = 'pdf';
        pageCount = await countPdfPages(body);
        thumb = await pdfThumbnail(body);
        break;
      case 'jpeg':
      case 'png':
        kind = 'photo';
        pageCount = 1;
        thumb = await photoThumbnail(body);
        break;
      case 'heic': {
        kind = 'photo';
        pageCount = 1;
        const jpeg = await heicToJpeg(body);
        printKey = storageKeys.print(file.orderId, file.id, 'jpg');
        await storage.put(printKey, jpeg, 'image/jpeg');
        createdKeys.push(printKey);
        thumb = await photoThumbnail(jpeg);
        break;
      }
      default:
        throw new RejectFileError(MESSAGES.unsupported);
    }

    let thumbnailKey: string | null = null;
    if (thumb) {
      thumbnailKey = storageKeys.thumbnail(file.orderId, file.id);
      await storage.put(thumbnailKey, thumb, 'image/jpeg');
      createdKeys.push(thumbnailKey);
    }

    await db.$transaction(async (tx) => {
      await tx.orderFile.update({
        where: { id: file.id },
        // A photo has no page range.
        data: { kind, pageCount, printKey, thumbnailKey, status: 'processed', errorMessage: null, ...(kind === 'photo' ? { pageRange: null } : {}) },
      });
      await recalculateOrder(tx, file.orderId);
    });
    await notifyOrderChanged(db, file.orderId);
    log('processed', { fileId, kind, pageCount, type });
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
