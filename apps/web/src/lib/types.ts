import type { ColorMode, FileStatus, Layout, PaperSize, PaymentMethod, PaymentMode, PaymentStatus, Sides } from '@qrprint/shared/enums';
import type { OrderStatus, QueueColumn } from '@qrprint/shared/order-state';

export type ColourPrinter = 'ok' | 'offline' | 'none';

export interface ShopView {
  slug: string;
  name: string;
  address: string;
  isOpen: boolean;
  /** Set when opening hours have the shop closed: the next opening in Kathmandu time. */
  nextOpening: { day: 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'; time: string; today: boolean; tomorrow: boolean } | null;
  printerOnline: boolean;
  colourPrinter: ColourPrinter;
  prices: { colorMode: ColorMode; sides: Sides; paperSize: string; layout: string; pricePerPagePaisa: number }[];
  minOrderPaisa: number;
  payment: { qrLabels: string[]; payAtCounter: boolean; payAtPickup: { limitPaisa: number } | null };
}

export interface OrderFileView {
  id: string;
  name: string;
  kind: 'pdf' | 'photo' | 'id_card' | null;
  status: FileStatus;
  pageCount: number | null;
  copies: number;
  colorMode: ColorMode;
  sides: Sides;
  paperSize: PaperSize;
  layout: Layout;
  perPage: number | null;
  /** ID card copies: card or paper certificate. */
  doc: 'card' | 'paper' | null;
  pageRange: string | null;
  /** Mixed colour: these pages in colour, the rest B/W. */
  colorPages: string | null;
  /** Pages the server found colour on ("" none, null not checked). */
  detectedColorPages: string | null;
  billablePages: number;
  pricePaisa: number;
  error: string | null;
  thumbnailUrl: string | null;
}

export interface OrderView {
  id: string;
  shop: { slug: string; name: string; address: string };
  pickupCode: string;
  status: OrderStatus;
  paymentMode: PaymentMode | null;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus;
  totalPaisa: number;
  customerMessage: string | null;
  queuePosition: number | null;
  qrCodes: { id: string; label: string; imageUrl: string }[];
  payAtPickup: { limitPaisa: number } | null;
  qrLabels: string[];
  /** Per-sheet prices for photo layouts (passport), while the order is a draft. */
  layoutPrices: { layout: Layout; colorMode: ColorMode; pricePerPagePaisa: number }[];
  /** Page prices by paper size (A4, and A3 or Legal if the shop offers them), while a draft. */
  pagePrices: { paperSize: PaperSize; colorMode: ColorMode; sides: Sides; pricePerPagePaisa: number }[];
  /** "none": the shop's PCs have no colour printer, so colour isn't offered. "offline": its PC is off. */
  colourPrinter: ColourPrinter;
  files: OrderFileView[];
}

export interface QueueItem {
  id: string;
  pickupCode: string;
  status: OrderStatus;
  column: QueueColumn | null;
  paymentMode: PaymentMode | null;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus;
  totalPaisa: number;
  createdAt: string;
  releasedAt: string | null;
  claimedAt: string | null;
  updatedAt: string;
  files: {
    id: string;
    name: string;
    kind: string | null;
    pages: number;
    /** Mixed colour: some pages colour, the rest B/W; `split` once it is two print parts. */
    mixed: boolean;
    split: boolean;
    copies: number;
    colorMode: ColorMode;
    sides: Sides;
    paperSize: PaperSize;
    layout: Layout;
    perPage: number | null;
    doc: 'card' | 'paper' | null;
    status: FileStatus;
    error: string | null;
    /** The printer and PC the server gave it to. */
    printer: string | null;
    agentId: string | null;
    /** The server copy is deleted: only that PC can reprint it. */
    onlyOnPc: boolean;
  }[];
}

export interface AgentView {
  id: string;
  deviceName: string;
  paired: boolean;
  online: boolean;
  lastSeenAt: string | null;
  version: string | null;
  printers: { name: string; isDefault?: boolean; supportsDuplex?: boolean; supportsColor?: boolean }[];
  settings: { bwPrinter?: string | null; colorPrinter?: string | null; autoPrint?: boolean };
  roles: Record<string, PrinterRole>;
}

export type PrinterRole = 'bw' | 'color' | 'both' | 'off';
