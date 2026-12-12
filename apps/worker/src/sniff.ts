/** Detected from the file's first bytes, never from its name or declared type. */
export type SniffedType = 'pdf' | 'jpeg' | 'png' | 'heic' | 'unknown';

// HEVC-coded HEIF brands. Plain "mif1" is skipped: AVIF files carry it too.
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']);

export function sniffType(head: Buffer): SniffedType {
  // PDFs may have a little junk before %PDF; readers accept it within the first 1024 bytes.
  if (head.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') {
    // ftyp box: size(4) 'ftyp'(4) major brand(4) minor version(4) compatible brands(4 each)
    const end = Math.min(head.readUInt32BE(0), head.length);
    const brands = [head.toString('latin1', 8, 12)];
    for (let i = 16; i + 4 <= end; i += 4) brands.push(head.toString('latin1', i, i + 4));
    if (brands.some((b) => HEIC_BRANDS.has(b))) return 'heic';
  }
  return 'unknown';
}
