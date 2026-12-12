import type { Metadata, Viewport } from 'next';
import { anek, anekCode, mukta } from './fonts';
import './globals.css';

export const metadata: Metadata = {
  title: 'Print from your phone',
  description: 'Upload, pay and collect your prints at the counter.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#F6F8F7',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${anek.variable} ${anekCode.variable} ${mukta.variable}`}>
      <body className="font-body text-base antialiased">{children}</body>
    </html>
  );
}
