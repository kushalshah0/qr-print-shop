import type { Layout } from './enums';

/**
 * Photo layouts (V1): a photo placed on an A4 page at a known size, so a passport sheet or
 * two-up page prints the same on every printer. Geometry is in millimetres, origin top left.
 */

/** Photo layouts are A4 only. */
export const A4_MM = { w: 210, h: 297 } as const;

/** Printers can't print the outer 4–5 mm; 10 mm keeps the cutting lines on the paper. */
export const LAYOUT_MARGIN_MM = 10;

/** Nepali passport and most form photos: 35 × 45 mm. */
export const PASSPORT_PHOTO_MM = { w: 35, h: 45 } as const;
export const PASSPORT_GAP_MM = 3;
/** Photos on one passport sheet. 25 fills the page (5 × 5). */
export const PASSPORT_COUNTS = [4, 8, 12, 25] as const;
export const DEFAULT_PASSPORT_COUNT = 8;

/** The same photo two or four times on one page. */
export const N_UP_COUNTS = [2, 4] as const;
export const DEFAULT_N_UP = 2;

/** Layouts a photo can use. `id_card` is its own flow (front and back). */
export const PHOTO_LAYOUTS = ['fit', 'passport', 'n_up'] as const satisfies readonly Layout[];
export type PhotoLayout = (typeof PHOTO_LAYOUTS)[number];

/** Layouts with their own price per sheet, set by the shop. Two-up and four-up pages cost a normal page. */
export const PRICED_LAYOUTS = ['passport', 'id_card'] as const satisfies readonly Layout[];
export type PricedLayout = (typeof PRICED_LAYOUTS)[number];

/** The price rule a layout uses: n_up is a normal page. */
export function pricingLayout(layout: Layout): Layout {
  return layout === 'n_up' ? 'fit' : layout;
}

/** Layouts other than `fit` print on one side only. */
export const isBuiltLayout = (layout: Layout): boolean => layout !== 'fit';

/** The default photos-per-page for a layout, or null when it has none. */
export function defaultPerPage(layout: Layout): number | null {
  if (layout === 'passport') return DEFAULT_PASSPORT_COUNT;
  if (layout === 'n_up') return DEFAULT_N_UP;
  return null;
}

/** Null when `perPage` is fine for `layout`, else a sentence for the customer. */
export function perPageError(layout: Layout, perPage: number | null): string | null {
  if (layout === 'passport') {
    return (PASSPORT_COUNTS as readonly number[]).includes(perPage ?? -1) ? null : `Choose ${PASSPORT_COUNTS.join(', ')} photos on the sheet.`;
  }
  if (layout === 'n_up') return (N_UP_COUNTS as readonly number[]).includes(perPage ?? -1) ? null : 'Choose 2 or 4 photos on the page.';
  return perPage == null ? null : 'This layout has one photo on the page.';
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One photo on the page. `rotate`: turn the photo 90° clockwise before placing it. `crop`: fill the box, cutting the edges. */
export interface Slot extends Rect {
  rotate: boolean;
  crop: boolean;
}

export interface Line {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Sheet {
  page: { w: number; h: number };
  slots: Slot[];
  /** Thin grey lines to cut along. */
  cutLines: Line[];
}

/** The largest box of the photo's shape inside `cell`, centred, turned 90° if that makes it bigger. */
export function containRect(cell: Rect, photoAspect: number): Slot {
  const place = (aspect: number) => {
    const w = Math.min(cell.w, cell.h * aspect);
    const h = w / aspect;
    return { x: cell.x + (cell.w - w) / 2, y: cell.y + (cell.h - h) / 2, w, h };
  };
  const upright = place(photoAspect);
  const turned = place(1 / photoAspect);
  return turned.w * turned.h > upright.w * upright.h + 1e-6 ? { ...turned, rotate: true, crop: false } : { ...upright, rotate: false, crop: false };
}

function boxOutline(r: Rect): Line[] {
  return [
    { x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y },
    { x1: r.x + r.w, y1: r.y, x2: r.x + r.w, y2: r.y + r.h },
    { x1: r.x, y1: r.y + r.h, x2: r.x + r.w, y2: r.y + r.h },
    { x1: r.x, y1: r.y, x2: r.x, y2: r.y + r.h },
  ];
}

/** Passport photos, row by row from the top, the block centred across the page. Each photo has its own cutting outline. */
function passportSheet(count: number): Sheet {
  const { w: pw, h: ph } = PASSPORT_PHOTO_MM;
  const usableW = A4_MM.w - 2 * LAYOUT_MARGIN_MM;
  const usableH = A4_MM.h - 2 * LAYOUT_MARGIN_MM;
  const cols = Math.floor((usableW + PASSPORT_GAP_MM) / (pw + PASSPORT_GAP_MM));
  const rows = Math.floor((usableH + PASSPORT_GAP_MM) / (ph + PASSPORT_GAP_MM));
  const n = Math.min(count, cols * rows);
  const left = (A4_MM.w - (cols * pw + (cols - 1) * PASSPORT_GAP_MM)) / 2;
  const slots: Slot[] = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    slots.push({ x: left + c * (pw + PASSPORT_GAP_MM), y: LAYOUT_MARGIN_MM + r * (ph + PASSPORT_GAP_MM), w: pw, h: ph, rotate: false, crop: true });
  }
  return { page: { ...A4_MM }, slots, cutLines: slots.flatMap(boxOutline) };
}

/** Two halves (top and bottom) or four quarters, each with the whole photo, and cutting lines between them. */
function nUpSheet(perPage: number, photoAspect: number): Sheet {
  const cols = perPage === 4 ? 2 : 1;
  const rows = 2;
  const pad = LAYOUT_MARGIN_MM;
  const cellW = A4_MM.w / cols;
  const cellH = A4_MM.h / rows;
  const slots: Slot[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      slots.push(containRect({ x: c * cellW + pad, y: r * cellH + pad, w: cellW - 2 * pad, h: cellH - 2 * pad }, photoAspect));
    }
  }
  const cutLines: Line[] = [{ x1: 0, y1: cellH, x2: A4_MM.w, y2: cellH }];
  if (cols === 2) cutLines.push({ x1: cellW, y1: 0, x2: cellW, y2: A4_MM.h });
  return { page: { ...A4_MM }, slots, cutLines };
}

/** Where the photo goes for a built layout. `photoAspect` = width / height after EXIF rotation. */
export function sheetFor(layout: Layout, perPage: number | null, photoAspect: number): Sheet {
  if (!(photoAspect > 0) || !Number.isFinite(photoAspect)) throw new Error('Photo has no size.');
  const err = perPageError(layout, perPage);
  if (err) throw new Error(err);
  if (layout === 'passport') return passportSheet(perPage!);
  if (layout === 'n_up') return nUpSheet(perPage!, photoAspect);
  throw new Error(`No sheet for layout ${layout}.`);
}
