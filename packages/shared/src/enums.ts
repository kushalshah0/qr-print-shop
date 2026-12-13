// Enum values shared by API, worker and web. Keep in sync with packages/db/prisma/schema.prisma.

export const COLOR_MODES = ['bw', 'color'] as const;
export type ColorMode = (typeof COLOR_MODES)[number];

export const SIDES = ['single', 'double'] as const;
export type Sides = (typeof SIDES)[number];

// A3 and Legal only when the shop sets prices for them.
export const PAPER_SIZES = ['A4', 'A3', 'Legal'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];

/** Paper sizes in millimetres, portrait. */
export const PAPER_MM: Record<PaperSize, { w: number; h: number }> = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
  Legal: { w: 215.9, h: 355.6 },
};

// fit: as uploaded. passport and n_up: photo layouts built by the worker (layouts.ts). id_card: front and back on one page.
export const LAYOUTS = ['fit', 'id_card', 'passport', 'n_up'] as const;
export type Layout = (typeof LAYOUTS)[number];

export const FILE_KINDS = ['pdf', 'photo', 'id_card'] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export const FILE_STATUSES = [
  'uploading', // upload URL issued, file not registered yet
  'processing', // worker is counting pages / making a thumbnail
  'processed', // ready to be paid for and printed
  'rejected', // unsupported, too large, or encrypted
  'sent', // handed to the print agent
  'printing',
  'done',
  'failed',
] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

export const PAYMENT_MODES = ['pay_first', 'pay_at_pickup'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const PAYMENT_STATUSES = ['unpaid', 'claimed', 'paid', 'written_off'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

// khalti, esewa and fonepay are reserved for V1 gateway verification.
export const PAYMENT_METHODS = ['static_qr', 'counter', 'pickup', 'khalti', 'esewa', 'fonepay'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_RECORD_STATUSES = ['claimed', 'confirmed', 'rejected', 'written_off'] as const;
export type PaymentRecordStatus = (typeof PAYMENT_RECORD_STATUSES)[number];

export const PRINT_EVENTS = ['sent', 'printing', 'done', 'failed'] as const;
export type PrintEventKind = (typeof PRINT_EVENTS)[number];

export const SHOP_USER_ROLES = ['owner', 'staff'] as const;
export type ShopUserRole = (typeof SHOP_USER_ROLES)[number];

/** Upload limits from the plan: 25 MB a file, 10 files an order. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_PER_ORDER = 10;
