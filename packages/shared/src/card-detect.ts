/**
 * Finds a card or certificate in a photo, on the phone, without OpenCV (which would add
 * megabytes to the page). Works when the document stands out from what it lies on:
 *
 * 1. Estimate the background colour from the photo's border.
 * 2. Mark pixels far from it (Otsu threshold on the colour distance).
 * 3. Keep the largest connected blob, take its convex hull.
 * 4. Pick the four hull points that enclose the most area: the corners.
 *
 * When it can't tell (card on a table of the same colour, blurry photo), it returns a guess
 * inset from the edges and `found: false`; the customer drags the corners into place.
 */

import type { Point, Quad } from './id-card';

export const FALLBACK_QUAD: Quad = [
  [0.12, 0.12],
  [0.88, 0.12],
  [0.88, 0.88],
  [0.12, 0.88],
];

/** Pixels in the longer side of the image the detector works on. */
export const DETECT_SIZE = 320;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function otsu(hist: number[], total: number): number {
  let sum = 0;
  for (let i = 0; i < hist.length; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 0;
  for (let i = 0; i < hist.length; i++) {
    wB += hist[i]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      threshold = i;
    }
  }
  return threshold;
}

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Andrew's monotone chain. */
function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function area(q: Point[]): number {
  let a = 0;
  for (let i = 0; i < q.length; i++) {
    const [x1, y1] = q[i]!;
    const [x2, y2] = q[(i + 1) % q.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** The four hull points enclosing the most area: start from the extreme points, then improve one corner at a time. */
function largestQuad(hull: Point[]): Point[] {
  const n = hull.length;
  if (n <= 4) return hull;
  const by = (f: (p: Point) => number) => hull.reduce((best, p, i) => (f(p) > f(hull[best]!) ? i : best), 0);
  let idx = [by((p) => -p[0] - p[1]), by((p) => p[0] - p[1]), by((p) => p[0] + p[1]), by((p) => p[1] - p[0])].sort((a, b) => a - b);
  idx = [...new Set(idx)];
  while (idx.length < 4) idx = [...new Set([...idx, Math.floor((idx.length * n) / 4)])].sort((a, b) => a - b);
  let best = area(idx.map((i) => hull[i]!));
  for (let round = 0; round < 10; round++) {
    let improved = false;
    for (let k = 0; k < 4; k++) {
      const lo = idx[(k + 3) % 4]!;
      const hi = idx[(k + 1) % 4]!;
      // Candidates between the neighbouring corners along the hull, keeping the order.
      for (let step = 1; step < n; step++) {
        const c = (lo + step) % n;
        if (c === hi) break;
        const trial = [...idx];
        trial[k] = c;
        const a = area(trial.map((i) => hull[i]!));
        if (a > best + 1e-9) {
          best = a;
          idx = trial;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return idx.map((i) => hull[i]!);
}

/** Top left first, then clockwise on screen. */
export function orderCorners(points: Point[]): Quad {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cy = points.reduce((s, p) => s + p[1], 0) / points.length;
  const sorted = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const start = sorted.reduce((best, p, i) => (p[0] + p[1] < sorted[best]![0] + sorted[best]![1] ? i : best), 0);
  return [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]!) as Quad;
}

/** RGBA pixels (as from a canvas) → the document's corners as fractions of width and height. */
export function detectCard(rgba: Uint8ClampedArray, width: number, height: number): { corners: Quad; found: boolean } {
  const fail = { corners: FALLBACK_QUAD, found: false };
  const n = width * height;
  if (n < 400) return fail;

  // 1. Background colour: median of a thin frame around the edge.
  const frame = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= frame && x < width - frame && y >= frame && y < height - frame) continue;
      const i = (y * width + x) * 4;
      rs.push(rgba[i]!);
      gs.push(rgba[i + 1]!);
      bs.push(rgba[i + 2]!);
    }
  }
  const bg = [median(rs), median(gs), median(bs)];

  // 2. Distance from the background, 0..255, and an Otsu threshold (at least 28, so noise on a plain table isn't "card").
  const d = new Uint8Array(n);
  const hist = new Array<number>(256).fill(0);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const v = Math.min(255, Math.round(Math.hypot(rgba[i]! - bg[0]!, rgba[i + 1]! - bg[1]!, rgba[i + 2]! - bg[2]!) / 1.5));
    d[p] = v;
    hist[v]!++;
  }
  const t = Math.max(28, otsu(hist, n));

  // 3. Largest blob above the threshold (4-connected).
  const label = new Int32Array(n).fill(-1);
  let bestLabel = -1;
  let bestSize = 0;
  const stack: number[] = [];
  let next = 0;
  for (let p = 0; p < n; p++) {
    if (d[p]! <= t || label[p] !== -1) continue;
    let size = 0;
    label[p] = next;
    stack.push(p);
    while (stack.length) {
      const q = stack.pop()!;
      size++;
      const x = q % width;
      const y = (q - x) / width;
      const nb = [x > 0 ? q - 1 : -1, x < width - 1 ? q + 1 : -1, y > 0 ? q - width : -1, y < height - 1 ? q + width : -1];
      for (const r of nb) {
        if (r >= 0 && label[r] === -1 && d[r]! > t) {
          label[r] = next;
          stack.push(r);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = next;
    }
    next++;
  }
  // Too small to be the document, or it fills the whole photo (no background to tell it from).
  if (bestSize < n * 0.08 || bestSize > n * 0.97) return fail;

  // 4. Hull of the blob's row ends, then the biggest four-cornered shape inside it.
  const ends: Point[] = [];
  for (let y = 0; y < height; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < width; x++) {
      if (label[y * width + x] === bestLabel) {
        if (left < 0) left = x;
        right = x;
      }
    }
    if (left >= 0) ends.push([left, y], [right + 1, y]);
  }
  const hull = convexHull(ends);
  if (hull.length < 4) return fail;
  const quad = largestQuad(hull);
  if (quad.length < 4) return fail;
  // The quad should cover most of the blob; a blob far from four-sided (a hand, a shadow) is not a document.
  if (area(quad) < bestSize * 0.8) return fail;
  const corners = orderCorners(quad.map(([x, y]) => [x / width, (y + 0.5) / height] as Point));
  return { corners, found: true };
}
