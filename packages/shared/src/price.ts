import type { ColorMode, Layout, PaperSize, Sides } from './enums';
import { pricingLayout } from './layouts';
import { splitColour } from './mixed-colour';
import { countPagesInRange } from './page-range';

/** All money is integer paisa (1 rupee = 100 paisa). Never floats. */
export type Paisa = number;

export interface PriceRule {
  colorMode: ColorMode;
  sides: Sides;
  paperSize: PaperSize;
  layout: Layout;
  pricePerPagePaisa: Paisa;
  minOrderPaisa: Paisa;
}

export interface FilePriceInput {
  pageCount: number;
  pageRange?: string | null;
  copies: number;
  colorMode: ColorMode;
  sides: Sides;
  paperSize?: PaperSize;
  layout?: Layout;
  /** Mixed colour: these pages in colour, the rest B/W (colorMode is then 'bw'). */
  colorPages?: string | null;
}

export class PricingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PricingError';
  }
}

function assertPaisa(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PricingError(`${label} must be a whole, non-negative number of paisa.`);
  }
}

export function findRule(rules: PriceRule[], input: Pick<FilePriceInput, 'colorMode' | 'sides' | 'paperSize' | 'layout'>): PriceRule {
  const paperSize = input.paperSize ?? 'A4';
  const layout = pricingLayout(input.layout ?? 'fit');
  const match = (l: Layout) => rules.find((r) => r.colorMode === input.colorMode && r.sides === input.sides && r.paperSize === paperSize && r.layout === l);
  // An ID card copy costs one page unless the shop sets its own price for it.
  const rule = match(layout) ?? (layout === 'id_card' ? match('fit') : undefined);
  if (!rule) {
    if (layout === 'passport') throw new PricingError(`This shop does not print ${input.colorMode === 'bw' ? 'B/W' : 'colour'} passport photo sheets.`);
    throw new PricingError(`This shop has no price for ${input.colorMode === 'bw' ? 'B/W' : 'colour'}, ${input.sides}-sided ${paperSize}.`);
  }
  return rule;
}

export interface FilePrice {
  billablePages: number;
  ratePaisa: Paisa;
  pricePaisa: Paisa;
  /** Mixed colour: pages charged at the colour rate. */
  colourPages: number;
}

/** file price = pages in range × copies × rate(colour, sides) */
export function priceFile(rules: PriceRule[], input: FilePriceInput): FilePrice {
  if (!Number.isInteger(input.copies) || input.copies < 1) {
    throw new PricingError('Copies must be 1 or more.');
  }
  const rule = findRule(rules, input);
  assertPaisa(rule.pricePerPagePaisa, 'Price per page');
  const billablePages = countPagesInRange(input.pageRange, input.pageCount);
  if (input.colorPages) {
    const colour = findRule(rules, { ...input, colorMode: 'color' });
    assertPaisa(colour.pricePerPagePaisa, 'Price per page');
    const colourPages = splitColour(input.pageRange, input.colorPages, input.pageCount, input.sides).colourPages.length;
    const pricePaisa = (colourPages * colour.pricePerPagePaisa + (billablePages - colourPages) * rule.pricePerPagePaisa) * input.copies;
    assertPaisa(pricePaisa, 'File price');
    return { billablePages, ratePaisa: rule.pricePerPagePaisa, pricePaisa, colourPages };
  }
  const pricePaisa = billablePages * input.copies * rule.pricePerPagePaisa;
  assertPaisa(pricePaisa, 'File price');
  return { billablePages, ratePaisa: rule.pricePerPagePaisa, pricePaisa, colourPages: input.colorMode === 'color' ? billablePages : 0 };
}

export interface OrderTotal {
  subtotalPaisa: Paisa;
  minOrderPaisa: Paisa;
  totalPaisa: Paisa;
}

/** Order total = sum of file prices, raised to the shop's minimum order. */
export function orderTotal(filePrices: Paisa[], minOrderPaisa: Paisa): OrderTotal {
  assertPaisa(minOrderPaisa, 'Minimum order');
  let subtotalPaisa = 0;
  for (const p of filePrices) {
    assertPaisa(p, 'File price');
    subtotalPaisa += p;
  }
  const totalPaisa = filePrices.length === 0 ? 0 : Math.max(subtotalPaisa, minOrderPaisa);
  return { subtotalPaisa, minOrderPaisa, totalPaisa };
}

/** The shop's minimum order: the highest min_order_paisa across its rules (rules normally share one value). */
export function shopMinOrder(rules: PriceRule[]): Paisa {
  return rules.reduce((max, r) => Math.max(max, r.minOrderPaisa), 0);
}

/** "Rs 24" or "Rs 24.50" for display. */
export function formatRupees(paisa: Paisa): string {
  assertPaisa(paisa, 'Amount');
  const rupees = Math.floor(paisa / 100);
  const rest = paisa % 100;
  const whole = rupees.toLocaleString('en-IN');
  return rest === 0 ? `Rs ${whole}` : `Rs ${whole}.${String(rest).padStart(2, '0')}`;
}
