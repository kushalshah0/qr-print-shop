import type { ColorMode, Layout, PaperSize, Sides } from './enums';

/** A print job as the agent receives it: one order file. */
export interface AgentJob {
  id: string; // order file id
  orderId: string;
  pickupCode: string;
  fileName: string;
  kind: 'pdf' | 'photo';
  contentType: 'application/pdf' | 'image/jpeg' | 'image/png';
  pageCount: number;
  /** SumatraPDF page list such as "1-3,5", or null for every page. */
  pages: string | null;
  copies: number;
  colorMode: ColorMode;
  sides: Sides;
  paperSize: PaperSize;
  /** The installed printer the server chose for this file. Null only from servers before printer routing. */
  printer: string | null;
  /**
   * SumatraPDF -print-settings for `printer` (duplex only if that printer reports it), so the
   * agent passes it through instead of rebuilding it. Re-sent in the claim answer.
   */
  printSettings: string;
  /** False after the server deleted the file (e.g. a same-day reprint): use the local copy. */
  fileAvailable: boolean;
  reprint: boolean;
  releasedAt: string | null;
}

export interface PrinterInfo {
  name: string;
  isDefault?: boolean;
  supportsDuplex?: boolean;
  supportsColor?: boolean;
  /** Paper sizes the driver lists (A4, A3, Legal). Missing from agents before 0.2: any size is allowed. */
  paperSizes?: string[];
}

/** The dashboard shows an agent as offline after 90 seconds without a heartbeat. */
export const AGENT_OFFLINE_AFTER_MS = 90_000;
/** The agent sends a heartbeat every 30 seconds. */
export const AGENT_HEARTBEAT_MS = 30_000;
/** "Add PC" codes last 10 minutes. */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;

export function isAgentOnline(lastSeenAt: Date | string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return false;
  return now - new Date(lastSeenAt).getTime() < AGENT_OFFLINE_AFTER_MS;
}

/**
 * SumatraPDF -print-settings value, e.g. "2x,1-3,duplexlong,monochrome".
 * Duplex is only requested when the printer reports duplex support; otherwise it prints one side.
 */
export function sumatraPrintSettings(
  job: Pick<AgentJob, 'copies' | 'pages' | 'sides' | 'colorMode' | 'kind'> & { layout?: Layout; paperSize?: PaperSize },
  printer: Pick<PrinterInfo, 'supportsDuplex'> = {}): string {
  const parts = [`${job.copies}x`];
  if (job.pages) parts.push(job.pages);
  parts.push(job.sides === 'double' && printer.supportsDuplex ? 'duplexlong' : 'simplex');
  parts.push(job.colorMode === 'color' ? 'color' : 'monochrome');
  // Photos print as they are, fitted to the page.
  const built = !!job.layout && job.layout !== 'fit';
  // Photos fill the page; so do PDFs printed on paper other than A4 (an A4 PDF on A3 is enlarged).
  if (job.kind === 'photo' || (!built && job.paperSize && job.paperSize !== 'A4')) parts.push('fit');
  // Built layouts (passport sheet, ID card copy) are exact pages of the chosen size: print them at real size.
  else if (built) parts.push('noscale');
  if (job.paperSize && job.paperSize !== 'A4') parts.push(`paper=${job.paperSize === 'Legal' ? 'legal' : job.paperSize}`);
  return parts.join(',');
}

/** Which installed printer a job goes to: the colour printer for colour jobs, else the B/W one, else the default. */
export function choosePrinter(
  colorMode: ColorMode,
  printers: PrinterInfo[],
  settings: { bwPrinter?: string | null; colorPrinter?: string | null },
): PrinterInfo | null {
  const byName = (n?: string | null) => (n ? printers.find((p) => p.name === n) ?? null : null);
  const preferred = colorMode === 'color' ? byName(settings.colorPrinter) ?? byName(settings.bwPrinter) : byName(settings.bwPrinter) ?? byName(settings.colorPrinter);
  return preferred ?? printers.find((p) => p.isDefault) ?? printers[0] ?? null;
}

/** What a printer is used for, set per printer on the dashboard. */
export const PRINTER_ROLES = ['bw', 'color', 'both', 'off'] as const;
export type PrinterRole = (typeof PRINTER_ROLES)[number];
export const isPrinterRole = (v: unknown): v is PrinterRole => (PRINTER_ROLES as readonly unknown[]).includes(v);

/**
 * The role of each installed printer. The shop's choice on the dashboard wins; otherwise the
 * agent's own B/W and colour printer settings; and if neither names an installed printer,
 * the Windows default printer takes every job (B/W only if it can't print colour).
 */
export function printerRoles(
  printers: PrinterInfo[],
  settings: { bwPrinter?: string | null; colorPrinter?: string | null },
  overrides: Record<string, unknown> = {},
): Record<string, PrinterRole> {
  const roles: Record<string, PrinterRole> = {};
  for (const p of printers) {
    const set = overrides[p.name];
    if (isPrinterRole(set)) roles[p.name] = set;
    else {
      const bw = settings.bwPrinter === p.name;
      const color = settings.colorPrinter === p.name;
      roles[p.name] = bw && color ? 'both' : bw ? 'bw' : color ? 'color' : 'off';
    }
  }
  const anyConfigured = printers.some((p) => isPrinterRole(overrides[p.name]) || settings.bwPrinter === p.name || settings.colorPrinter === p.name);
  if (!anyConfigured && printers.length) {
    const fallback = printers.find((p) => p.isDefault) ?? printers[0]!;
    roles[fallback.name] = fallback.supportsColor === false ? 'bw' : 'both';
  }
  return roles;
}

/** Can a printer with this role take a job? Colour jobs never go to a B/W printer, and B/W jobs don't use the colour printer (its ink costs more) unless it is set to "both". */
export function roleTakes(role: PrinterRole, colorMode: ColorMode): boolean {
  if (role === 'both') return true;
  return role === colorMode;
}

export interface PrinterSlot {
  agentId: string;
  printer: string;
  role: PrinterRole;
  /** Files given to this printer and not printed yet. */
  load: number;
  /** As the agent reported; unknown means any size. */
  paperSizes?: string[];
}

/** Can this printer take the paper? A4 always; others when the driver lists them, or when the agent doesn't report sizes. */
export function takesPaper(slot: Pick<PrinterSlot, 'paperSizes'>, paperSize: PaperSize = 'A4'): boolean {
  return paperSize === 'A4' || !slot.paperSizes || slot.paperSizes.includes(paperSize);
}

/** The printer for a new file: one that takes its colour mode and paper, with the fewest unprinted files. Ties keep the list order. */
export function pickPrinter(colorMode: ColorMode, slots: PrinterSlot[], paperSize: PaperSize = 'A4'): PrinterSlot | null {
  let best: PrinterSlot | null = null;
  for (const s of slots) if (roleTakes(s.role, colorMode) && takesPaper(s, paperSize) && (!best || s.load < best.load)) best = s;
  return best;
}
