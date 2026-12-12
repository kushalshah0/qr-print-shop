import { PolicyLinks } from '@/components/policy-page';
import { InkStrip } from '@/components/ui';

export default function Home() {
  return (
    <main className="mx-auto max-w-xl px-4 pt-16">
      <InkStrip />
      <h1 className="mt-5 font-display text-title font-semibold">Print from your phone</h1>
      <p className="mt-3 text-graphite">Scan the QR code at the shop counter to upload your files.</p>
      <a href="/dashboard" className="mt-8 inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
        Shop login
      </a>
      <p className="mt-2 text-small text-graphite">
        Run a print shop?{' '}
        <a href="/signup" className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
          Sign up your shop
        </a>
      </p>
      <PolicyLinks />
    </main>
  );
}
