import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import QRCode from 'qrcode';

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const TONER = hex('#17212B');
const GRAPHITE = hex('#5D6B78');
const CYAN = hex('#0A7C8C');

/** A4 counter poster, centred: a headline, a large QR to the shop page, four short steps and the privacy line. */
export async function buildPoster(shop: { name: string }, url: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${shop.name} - scan to print`);
  const page = doc.addPage([595.28, 841.89]); // A4 in points
  const { width, height } = page.getSize();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const centred = (text: string, y: number, size: number, font: typeof bold, color: typeof TONER) =>
    page.drawText(text, { x: (width - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color });

  const steps = [
    'Scan the code and upload your PDFs or photos.',
    'Choose copies, colour and pages. The price shows as you go.',
    "Pay by the shop's QR, at the counter, or when you collect.",
    'Collect your prints with your pickup code.',
  ];
  const qrSize = 300; // about 10.5 cm: scans easily from arm's length
  const stepGap = 34;
  // Heights from the headline's top to the privacy line, so the whole block sits in the middle of the page.
  const block = 30 + 36 + 44 + qrSize + 56 + stepGap * (steps.length - 1) + 48 + 11;
  let y = (height + block) / 2 - 30;

  centred('Scan to print from your phone', y, 30, bold, TONER);
  y -= 36;
  centred('No app, no WhatsApp, no pen drive.', y, 16, regular, GRAPHITE);
  y -= 44;

  const qrPng = await QRCode.toBuffer(url, { errorCorrectionLevel: 'M', margin: 1, width: 1200, color: { dark: '#17212B', light: '#FFFFFF' } });
  const qr = await doc.embedPng(qrPng);
  y -= qrSize;
  page.drawImage(qr, { x: (width - qrSize) / 2, y, width: qrSize, height: qrSize });
  y -= 56;

  // The steps read as a list, so they stay left-aligned inside a block centred on the page.
  const stepsWidth = 34 + Math.max(...steps.map((text) => regular.widthOfTextAtSize(text, 15)));
  const x = (width - stepsWidth) / 2;
  steps.forEach((text, i) => {
    page.drawCircle({ x: x + 11, y: y + 5, size: 11, color: CYAN });
    const n = String(i + 1);
    page.drawText(n, { x: x + 11 - bold.widthOfTextAtSize(n, 12) / 2, y: y + 1, size: 12, font: bold, color: rgb(1, 1, 1) });
    page.drawText(text, { x: x + 34, y, size: 15, font: regular, color: TONER });
    y -= stepGap;
  });

  centred('Your files are deleted after printing, and always within 24 hours.', y - 48 + stepGap, 11, regular, GRAPHITE);
  return doc.save();
}
