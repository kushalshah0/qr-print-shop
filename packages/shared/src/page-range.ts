export class PageRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageRangeError';
  }
}

/**
 * Parse a page range such as "1-3, 5, 8-" against a document of `pageCount` pages.
 * Empty or missing input means every page. Open-ended ranges ("8-") run to the last page.
 * Returns the sorted, de-duplicated list of 1-based page numbers.
 */
export function parsePageRange(input: string | null | undefined, pageCount: number): number[] {
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new PageRangeError('The document has no pages.');
  }
  const text = (input ?? '').trim();
  if (text === '') {
    return Array.from({ length: pageCount }, (_, i) => i + 1);
  }

  const pages = new Set<number>();
  for (const rawPart of text.split(',')) {
    const part = rawPart.trim();
    if (part === '') continue;

    const match = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!match || (!match[1] && !match[3])) {
      throw new PageRangeError(`"${part}" is not a page or a range like 2-5.`);
    }
    const [, startText, dash, endText] = match;
    const start = startText ? Number(startText) : 1;
    const end = dash ? (endText ? Number(endText) : pageCount) : start;

    if (start < 1 || end < 1) throw new PageRangeError('Pages start at 1.');
    if (start > end) throw new PageRangeError(`"${part}" runs backwards. Write it as ${end}-${start}.`);
    if (end > pageCount) {
      throw new PageRangeError(`This file has ${pageCount} page${pageCount === 1 ? '' : 's'}; "${part}" goes past the end.`);
    }
    for (let p = start; p <= end; p++) pages.add(p);
  }

  if (pages.size === 0) throw new PageRangeError('Choose at least one page.');
  return [...pages].sort((a, b) => a - b);
}

/** Number of pages a range selects. */
export function countPagesInRange(input: string | null | undefined, pageCount: number): number {
  return parsePageRange(input, pageCount).length;
}

/** Compact form for SumatraPDF's -print-settings, e.g. [1,2,3,5] -> "1-3,5". */
export function formatPageList(pages: number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}
