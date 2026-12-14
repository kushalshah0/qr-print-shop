import type { Sides } from './enums';
import { PageRangeError, parsePageRange } from './page-range';

/**
 * Mixed colour: a PDF where only some pages print in colour (a project report with a few charts).
 * The colour pages go to a colour printer, the rest to a B/W printer, as two print parts.
 */

export interface ColourSplit {
  /** Pages the customer pays colour for (inside the printed range). */
  colourPages: number[];
  /** Pages printed on the B/W printer. */
  bwPrint: number[];
  /** Pages printed on the colour printer: the colour pages, plus their sheet's other side when double-sided. */
  colourPrint: number[];
}

/**
 * Split the printed pages. Double-sided, pages pair up into sheets in print order (1st+2nd,
 * 3rd+4th of the range); a sheet with any colour page prints whole on the colour printer.
 * Throws PageRangeError with a sentence for the customer.
 */
export function splitColour(pageRange: string | null | undefined, colourPages: string, pageCount: number, sides: Sides): ColourSplit {
  const printed = parsePageRange(pageRange, pageCount);
  let wanted: number[];
  try {
    wanted = parsePageRange(colourPages, pageCount);
  } catch (e) {
    if (e instanceof PageRangeError && !(colourPages ?? '').trim()) throw new PageRangeError('Write which pages are in colour, for example 5, 12, 18.');
    throw e;
  }
  const inRange = new Set(printed);
  const colour = wanted.filter((p) => inRange.has(p));
  if (colour.length === 0) throw new PageRangeError('None of these colour pages are in the pages you print.');
  if (colour.length === printed.length) throw new PageRangeError('Every page you print is in colour. Choose Colour instead.');

  const isColour = new Set(colour);
  const colourPrint = new Set<number>();
  const step = sides === 'double' ? 2 : 1;
  for (let i = 0; i < printed.length; i += step) {
    const sheet = printed.slice(i, i + step);
    if (sheet.some((p) => isColour.has(p))) sheet.forEach((p) => colourPrint.add(p));
  }
  if (colourPrint.size === printed.length) throw new PageRangeError('Every sheet has a colour page on it. Choose Colour instead.');
  return { colourPages: colour, bwPrint: printed.filter((p) => !colourPrint.has(p)), colourPrint: [...colourPrint] };
}
