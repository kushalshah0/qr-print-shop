import { PAPER_MM, type PaperSize } from './enums';
import { LAYOUT_MARGIN_MM, type Line, type Rect } from './layouts';

/**
 * ID card copy (V1): the front and back of a card or certificate, each cut out of its photo
 * and straightened, on one A4 page. Corners come from the phone (found automatically, moved
 * by hand if needed); the worker does the straightening.
 */

/**
 * `card`: national ID, driving licence, PAN and other plastic cards, printed at the real ID-1 size.
 * `paper`: the paper citizenship certificate and other documents, kept in shape and made as large as half a page allows.
 */
export const ID_DOCS = ['card', 'paper'] as const;
export type IdDoc = (typeof ID_DOCS)[number];

/** ISO/IEC 7810 ID-1, the size of a bank card. */
export const ID1_MM = { w: 85.6, h: 54 } as const;

/** A point as a fraction of the (upright) photo's width and height. */
export type Point = [number, number];
/** Top left, top right, bottom right, bottom left. */
export type Quad = [Point, Point, Point, Point];

export interface CardInfo {
  doc: IdDoc;
  front: Quad;
  back: Quad;
}

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Null when the four corners make a usable outline, else a sentence for the customer. */
export function quadError(q: Quad): string | null {
  if (q.length !== 4 || q.some((p) => p.length !== 2 || !p.every((v) => Number.isFinite(v) && v >= -0.01 && v <= 1.01))) {
    return 'The corners must be inside the photo.';
  }
  // Clockwise and convex: every turn has the same sign.
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = [q[i]!, q[(i + 1) % 4]!, q[(i + 2) % 4]!];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-6) return 'Move the corners apart so they outline the card.';
    const s = Math.sign(cross);
    if (sign && s !== sign) return 'The corners cross over. Put each one on its own corner of the card.';
    sign = s;
  }
  if (sign < 0) return 'Put the corners in order: top left, top right, bottom right, bottom left.';
  if (Math.min(dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0])) < 0.05) return 'The card is too small in the photo. Take it closer.';
  return null;
}

/**
 * Width / height of the document as photographed, from the corners and the photo's own shape
 * (`photoAspect` = photo width / height). An estimate: perspective shortens the far edge.
 */
export function quadAspect(q: Quad, photoAspect: number): number {
  const px = (p: Point): Point => [p[0] * photoAspect, p[1]];
  const [a, b, c, d] = q.map(px) as Quad;
  const w = (dist(a, b) + dist(d, c)) / 2;
  const h = (dist(a, d) + dist(b, c)) / 2;
  return w / h;
}

/** The printed size in mm: ID-1 for cards (turned if photographed upright), else the document's shape, as large as half an A4 page allows. */
export function printedSize(doc: IdDoc, aspect: number, paper: PaperSize = 'A4'): { w: number; h: number } {
  if (doc === 'card') return aspect >= 1 ? { ...ID1_MM } : { w: ID1_MM.h, h: ID1_MM.w };
  const box = halfBox(paper);
  const w = Math.min(box.w, box.h * aspect);
  return { w, h: w / aspect };
}

/** The area each side may use: half the page minus the margins. */
function halfBox(paper: PaperSize): { w: number; h: number } {
  const page = PAPER_MM[paper];
  return { w: page.w - 2 * LAYOUT_MARGIN_MM, h: page.h / 2 - 2 * LAYOUT_MARGIN_MM };
}

export interface IdSheet {
  page: { w: number; h: number };
  front: Rect;
  back: Rect;
  /** Cards get a cutting outline; paper documents are copied as they are. */
  cutLines: Line[];
}

/** Front centred in the top half, back centred in the bottom half. Sizes in mm. */
export function idSheet(doc: IdDoc, front: { w: number; h: number }, back: { w: number; h: number }, paper: PaperSize = 'A4'): IdSheet {
  const page = PAPER_MM[paper];
  const half = page.h / 2;
  const place = (s: { w: number; h: number }, top: number): Rect => ({ x: (page.w - s.w) / 2, y: top + (half - s.h) / 2, w: s.w, h: s.h });
  const f = place(front, 0);
  const b = place(back, half);
  const outline = (r: Rect): Line[] => [
    { x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y },
    { x1: r.x + r.w, y1: r.y, x2: r.x + r.w, y2: r.y + r.h },
    { x1: r.x, y1: r.y + r.h, x2: r.x + r.w, y2: r.y + r.h },
    { x1: r.x, y1: r.y, x2: r.x, y2: r.y + r.h },
  ];
  return { page: { ...page }, front: f, back: b, cutLines: doc === 'card' ? [...outline(f), ...outline(b)] : [] };
}

/**
 * The 3 × 3 projective map (row-major, h[8] = 1) that takes `from[i]` to `to[i]`.
 * Solves the 8 × 8 system by Gaussian elimination with partial pivoting.
 */
export function homography(from: Quad, to: Quad): number[] {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]!;
    const [u, v] = to[i]!;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    if (Math.abs(a[pivot]![col]!) < 1e-12) throw new Error('The corners do not outline a shape.');
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = a[r]![col]! / a[col]![col]!;
      for (let c = col; c < 9; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return [...a.map((row, i) => row[8]! / row[i]!), 1];
}

export function applyHomography(h: number[], x: number, y: number): Point {
  const w = h[6]! * x + h[7]! * y + h[8]!;
  return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
}

/** Pixels: RGB (3 channels) on the server, RGBA (4) from a browser canvas. */
export interface Pixels {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 3 | 4;
}

/**
 * Cut the outlined document out of the photo and straighten it to `outW` × `outH` pixels:
 * every output pixel is mapped back into the photo and sampled bilinearly. Used by the worker
 * for the printed page and by the phone for the preview. Output has the input's channels.
 */
export function warp(src: Pixels, corners: Quad, outW: number, outH: number): Uint8ClampedArray {
  const from: Quad = [[0, 0], [outW, 0], [outW, outH], [0, outH]];
  // Corners are in pixel-edge coordinates (0..width); samples are taken at pixel centres.
  const to = corners.map(([x, y]) => [x * src.width, y * src.height]) as Quad;
  const h = homography(from, to);
  const { data, width, height, channels: ch } = src;
  const out = new Uint8ClampedArray(outW * outH * ch).fill(255);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const [ex, ey] = applyHomography(h, x + 0.5, y + 0.5);
      if (ex < 0 || ey < 0 || ex > width || ey > height) continue;
      const sx = Math.min(Math.max(ex - 0.5, 0), width - 1);
      const sy = Math.min(Math.max(ey - 0.5, 0), height - 1);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, width - 1);
      const y1 = Math.min(y0 + 1, height - 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const o = (y * outW + x) * ch;
      for (let c = 0; c < 3; c++) {
        const top = data[(y0 * width + x0) * ch + c]! * (1 - fx) + data[(y0 * width + x1) * ch + c]! * fx;
        const bottom = data[(y1 * width + x0) * ch + c]! * (1 - fx) + data[(y1 * width + x1) * ch + c]! * fx;
        out[o + c] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return out;
}
