import type { Metadata, Viewport } from 'next';
import { anek, anekCode, mukta } from './fonts';
import { THEME_SCRIPT } from '@/components/theme-toggle';
import './globals.css';

export const metadata: Metadata = {
  title: 'Print from your phone',
  description: 'Upload, pay and collect your prints at the counter.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F6F8F7' },
    { media: '(prefers-color-scheme: dark)', color: '#0F151B' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme script sets data-theme before React loads, hence suppressHydrationWarning.
    <html lang="en" className={`${anek.variable} ${anekCode.variable} ${mukta.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="font-body text-base antialiased">{children}</body>
    </html>
  );
}
