import localFont from 'next/font/local';
import { Mukta } from 'next/font/google';

/*
 * Anek Latin (OFL, see src/fonts/OFL-AnekLatin.txt), cut down from the variable font with
 * fonttools to stay inside the 200 KB page budget:
 * - text: normal width, weights 500-800, Latin only (~20 KB) for headings and prices
 * - code: extra wide and heavy, only A-Z, 0-9 and "-" (~4 KB) for the pickup code
 */
export const anek = localFont({
  src: '../fonts/anek-latin-text.woff2',
  weight: '500 800',
  display: 'swap',
  variable: '--font-anek',
});

export const anekCode = localFont({
  src: '../fonts/anek-latin-code.woff2',
  weight: '800',
  display: 'swap',
  variable: '--font-anek-code',
  preload: false,
});

// Mukta covers Latin and Devanagari; only Latin is loaded until the Nepali interface (V2).
export const mukta = Mukta({
  subsets: ['latin'],
  weight: ['400', '600'],
  display: 'swap',
  variable: '--font-mukta',
});
