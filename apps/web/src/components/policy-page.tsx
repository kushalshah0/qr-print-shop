import { InkStrip } from '@/components/ui';
import { t } from '@/i18n';
import { ThemeToggle } from './theme-toggle';

type Policy = { title: string; intro: string; sections: readonly { heading: string; body: readonly string[] }[] };

/** Privacy and terms: one readable column, plain headings, the date at the top. */
export function PolicyPage({ policy, other }: { policy: Policy; other: { href: string; label: string } }) {
  return (
    <main className="mx-auto max-w-xl px-4 pb-16 pt-8">
      <InkStrip />
      <h1 className="mt-5 font-display text-title font-semibold">{policy.title}</h1>
      <p className="mt-1 text-small text-graphite">{t.policy.updated}</p>
      <p className="mt-4 text-lead">{policy.intro}</p>
      {policy.sections.map((s) => (
        <section key={s.heading} className="mt-8">
          <h2 className="font-display text-lead font-semibold">{s.heading}</h2>
          {s.body.map((p) => (
            <p key={p.slice(0, 40)} className="mt-2 text-base">
              {p}
            </p>
          ))}
        </section>
      ))}
      <p className="mt-10 border-t border-hairline pt-4 text-small">
        <a href={other.href} className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
          {other.label}
        </a>
      </p>
    </main>
  );
}

/** The two links under customer screens. */
/** `mb-28` by default: clears the bottom bar on the customer screens. */
export function PolicyLinks({ className = 'mb-28', theme = true }: { className?: string; theme?: boolean }) {
  return (
    <nav aria-label="Policies" className={`mt-6 ${className} flex gap-5 border-t border-hairline pt-2 text-small text-graphite`}>
      <a href="/privacy" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">{t.policy.privacyLink}</a>
      <a href="/terms" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">{t.policy.termsLink}</a>
      {theme && <ThemeToggle className="ml-auto" />}
    </nav>
  );
}
