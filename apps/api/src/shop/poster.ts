import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const TONER = hex('#17212B');
const GRAPHITE = hex('#5D6B78');
const CYAN = hex('#0A7C8C');
const YELLOW = hex('#E8B10E');
const MAGENTA = hex('#C2306B');

/** A4 counter poster: shop name, a large QR to the shop page, and four short steps. */
export async function buildPoster(shop: { name: string; address: string }, url: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${shop.name} - scan to print`);
  const page = doc.addPage([595.28, 841.89]); // A4 in points
  const { width, height } = page.getSize();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const margin = 56;

  // The three inks as a thin band across the top, like a printer's test strip.
  const band = (width - margin * 2) / 3;
  [CYAN, YELLOW, MAGENTA].forEach((color, i) => page.drawRectangle({ x: margin + band * i, y: height - 64, width: band, height: 8, color }));

  page.drawText(shop.name, { x: margin, y: height - 120, size: 34, font: bold, color: TONER, maxWidth: width - margin * 2 });
  if (shop.address) page.drawText(shop.address, { x: margin, y: height - 150, size: 14, font: regular, color: GRAPHITE });

  page.drawText('Scan to print from your phone', { x: margin, y: height - 220, size: 26, font: bold, color: TONER });
  page.drawText('No app, no WhatsApp, no pen drive.', { x: margin, y: height - 250, size: 15, font: regular, color: GRAPHITE });

  const qrPng = await QRCode.toBuffer(url, { errorCorrectionLevel: 'M', margin: 1, width: 1200, color: { dark: '#17212B', light: '#FFFFFF' } });
  const qr = await doc.embedPng(qrPng);
  const qrSize = 260; // about 9 cm: scans easily from arm's length
  const qrY = height - 290 - qrSize;
  page.drawImage(qr, { x: (width - qrSize) / 2, y: qrY, width: qrSize, height: qrSize });

  const steps = [
    'Scan the code and upload your PDFs or photos.',
    'Choose copies, colour and pages. The price shows as you go.',
    "Pay by the shop's QR, at the counter, or when you collect.",
    'Collect your prints with your pickup code.',
  ];
  let y = qrY - 56;
  steps.forEach((text, i) => {
    page.drawCircle({ x: margin + 11, y: y + 5, size: 11, color: CYAN });
    const n = String(i + 1);
    page.drawText(n, { x: margin + 11 - bold.widthOfTextAtSize(n, 12) / 2, y: y + 1, size: 12, font: bold, color: rgb(1, 1, 1) });
    page.drawText(text, { x: margin + 34, y, size: 15, font: regular, color: TONER });
    y -= 34;
  });

  page.drawText('Your files are deleted after printing, and always within 24 hours.', { x: margin, y: 84, size: 11, font: regular, color: GRAPHITE });
  page.drawText(url, { x: margin, y: 64, size: 11, font: regular, color: CYAN });
  return doc.save();
}
