import type { Metadata } from 'next';
import { TRIAL_DAYS } from '@qrprint/shared/accounts';
import { PolicyLinks } from '@/components/policy-page';
import { InkStrip } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';

export const metadata: Metadata = {
  title: 'QR Print Shop: print from your phone',
  description: 'Customers scan your QR code, upload from their phone and pay you. The job prints by itself and they collect it with a pickup code.',
};

const steps = [
  { title: 'Scan', body: 'The customer scans the QR code on your counter. No app, no login.' },
  { title: 'Upload and choose', body: 'PDFs and photos from the phone. Pages, copies, colour and sides, with the price as they go.' },
  { title: 'Pay you', body: 'Your own payment QR, cash at the counter, or pay at pickup. You confirm, then it prints.' },
  { title: 'Collect', body: 'Their phone shows a pickup code when the prints are ready. You hand them over.' },
];

const features = [
  { ink: 'bg-cyan-ink', title: 'Prints by itself', body: 'Confirm the payment and the job goes to the right printer, B/W or colour.' },
  { ink: 'bg-yellow-ink', title: 'Mixed colour reports', body: 'Colour pages in colour, the rest B/W.' },
  { ink: 'bg-magenta-ink', title: 'ID cards and passport photos', body: 'Card copies straightened, photo sheets ready to cut.' },
  { ink: 'bg-cyan-ink', title: 'Your prices, your money', body: 'Your own rates. Payments go straight to your QR.' },
  { ink: 'bg-yellow-ink', title: 'One board for the counter', body: 'Payments, printing and pickups in one place.' },
  { ink: 'bg-magenta-ink', title: 'Files deleted after printing', body: 'Always within 24 hours. Staff never see what is inside.' },
];

function HeroSlip() {
  return (
    <div className="relative mx-auto w-full max-w-[340px]">
      {/* The printer's paper slot: the slip rises out of this edge. */}
      <div className="overflow-hidden border-b-2 border-toner pt-2">
        <div className="slip slip-emerge px-6 pb-7 pt-8">
          <div aria-hidden className="h-1.5 w-12 rounded-full bg-magenta-ink" />
          <p className="mt-4 text-small font-semibold text-graphite">Your pickup code</p>
          <p className="slip-code mt-1 text-magenta-ink">K4-27</p>
          <div className="slip-tear my-5" />
          <p className="font-display text-lead font-semibold">Ready to collect</p>
          <dl className="mt-3 grid gap-1.5 text-small">
            <div className="flex justify-between gap-4">
              <dt className="truncate">project-report.pdf</dt>
              <dd className="flex-none text-graphite">24 pages · Mixed</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="truncate">ID card copy</dt>
              <dd className="flex-none text-graphite">Colour</dd>
            </div>
            <div className="mt-2 flex justify-between gap-4 border-t border-hairline pt-2 font-semibold">
              <dt>Paid by QR</dt>
              <dd className="figures text-lead">Rs 76</dd>
            </div>
          </dl>
        </div>
      </div>
      {/* The printer body under the slot. */}
      <div aria-hidden className="night h-4 rounded-b-sheet bg-toner" />
    </div>
  );
}

export default function Home() {
  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6">
      <header className="flex items-center justify-between gap-4 py-5">
        <a href="/" className="flex items-center gap-3 font-display text-lead font-semibold">
          <InkStrip />
          QR Print Shop
        </a>
        <div className="flex items-center gap-5">
          <ThemeToggle className="text-graphite hover:text-toner" />
          <a href="/login" className="inline-flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
            Shop login
          </a>
        </div>
      </header>

      <main className="flex flex-col">
        <section className="grid items-center gap-12 pb-16 pt-8 md:grid-cols-[1.15fr_1fr] md:pt-16">
          <div>
            <p className="text-small font-semibold uppercase tracking-wide text-cyan-ink">For print and photocopy shops</p>
            <h1 className="mt-3 font-display text-title font-bold md:text-code">Your customers send the files. Your printer does the rest.</h1>
            <p className="mt-5 max-w-xl text-lead text-graphite">
              No more files on WhatsApp or pen drives at the counter. Customers scan your QR code, upload from their phone and pay you. The job prints by itself, and they collect it with a pickup code.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
              <a href="/signup" className="inline-flex min-h-12 items-center justify-center rounded-sheet bg-cyan-ink px-6 font-semibold text-white transition-colors hover:bg-cyan-deep">
                Sign up your shop
              </a>
              <span className="text-small text-graphite">Free for {TRIAL_DAYS} days.</span>
            </div>
          </div>
          <HeroSlip />
        </section>

        {/* Customers who came here without scanning: first thing on a phone. */}
        <aside className="order-first mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-sheet border border-hairline bg-sheet px-5 py-4 md:order-none md:mt-0">
          <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6 flex-none text-cyan-ink" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2" />
          </svg>
          <p className="font-semibold">Here to print something?</p>
          <p className="text-graphite">Scan the QR code at the shop counter to upload your files.</p>
        </aside>

        <section className="py-16" aria-labelledby="how">
          <h2 id="how" className="font-display text-title font-semibold">
            How it works
          </h2>
          <ol className="mt-8 grid gap-px overflow-hidden rounded-sheet border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((s, i) => (
              <li key={s.title} className="bg-sheet p-5">
                <span className="figures text-title font-bold text-magenta-ink">{i + 1}</span>
                <h3 className="mt-2 font-display text-lead font-semibold">{s.title}</h3>
                <p className="mt-1 text-graphite">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="pb-16" aria-labelledby="shop">
          <h2 id="shop" className="font-display text-title font-semibold">
            Made for the counter
          </h2>
          <ul className="mt-8 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <li key={f.title}>
                <span aria-hidden className={`block h-1 w-8 rounded-full ${f.ink}`} />
                <h3 className="mt-3 font-display text-lead font-semibold">{f.title}</h3>
                <p className="mt-1 text-graphite">{f.body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="night rounded-sheet bg-toner px-6 py-10 text-white sm:px-10">
          <InkStrip />
          <h2 className="mt-4 font-display text-title font-semibold">Put a QR code on your counter this week</h2>
          <p className="mt-2 max-w-xl text-white/80">Sign up, set your prices, print your poster and install the print app on the shop PC.</p>
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
            <a href="/signup" className="inline-flex min-h-12 items-center justify-center rounded-sheet bg-cyan-ink px-6 font-semibold text-white transition-colors hover:bg-cyan-deep">
              Sign up your shop
            </a>
            <a href="/login" className="inline-flex min-h-11 items-center font-semibold text-white underline-offset-4 hover:underline">
              I already have an account
            </a>
          </div>
        </section>
      </main>

      <PolicyLinks className="mb-6" theme={false} />
    </div>
  );
}
