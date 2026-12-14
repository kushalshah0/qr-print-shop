'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, ErrorNote, InkStrip, Spinner } from '@/components/ui';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { getSession, Session, setSession, takeSignedOutReason } from '@/lib/session';
import { PasswordInput } from '@/components/password-input';
import { ThemeToggle } from '@/components/theme-toggle';

export default function LoginPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Why the last session ended (suspended, password reset, login turned off), shown once.
  useEffect(() => {
    // Already logged in: straight to the board.
    const s = getSession();
    if (s) return router.replace(s.mustChangePassword ? '/dashboard/account?first=1' : '/dashboard');
    const reason = takeSignedOutReason();
    if (reason) setError(reason);
  }, [router]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ accessToken: string; mustChangePassword: boolean; shop: Session['shop']; user: Session['user'] }>('/auth/login', {
        method: 'POST',
        json: { phone: String(form.get('phone') ?? ''), password: String(form.get('password') ?? '') },
      });
      setSession({ token: res.accessToken, shop: res.shop, user: res.user, mustChangePassword: res.mustChangePassword });
      router.replace(res.mustChangePassword ? '/dashboard/account?first=1' : '/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.errors.generic);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm px-4">
      <header className="flex items-center justify-between py-5">
        <Link href="/" className="inline-flex min-h-11 items-center gap-3 font-display text-lead font-semibold">
          <InkStrip />
          QR Print Shop
        </Link>
        <ThemeToggle className="text-graphite hover:text-toner" />
      </header>
      <main className="mt-6">
        {/* A sheet with a perforated top edge, like the pickup slip. */}
        <section className="slip rounded-b-sheet border-x border-b border-hairline px-6 pb-7 pt-9">
          <span aria-hidden className="block h-1.5 w-12 rounded-full bg-cyan-ink" />
          <h1 className="mt-4 font-display text-title font-semibold">{t.dashboard.loginTitle}</h1>
          <p className="mt-1 text-graphite">{t.dashboard.loginIntro}</p>
          <form onSubmit={submit} className="mt-6 grid grid-cols-1 gap-4">
            <label className="grid min-w-0 gap-1.5">
              <span className="text-small font-semibold text-graphite">{t.dashboard.phone}</span>
              <input name="phone" type="tel" inputMode="tel" autoComplete="username" required className="min-h-12 w-full min-w-0 rounded-sheet border border-hairline bg-paper px-3 text-lead focus:bg-sheet" />
            </label>
            <label className="grid min-w-0 gap-1.5">
              <span className="text-small font-semibold text-graphite">{t.dashboard.password}</span>
              <PasswordInput name="password" autoComplete="current-password" required className="min-h-12 w-full min-w-0 rounded-sheet border border-hairline bg-paper px-3 text-lead focus:bg-sheet" />
            </label>
            {error && <ErrorNote>{error}</ErrorNote>}
            <Button type="submit" busy={busy} className="mt-2">
              {busy && <Spinner />}
              {busy ? t.dashboard.loggingIn : t.dashboard.logIn}
            </Button>
          </form>
        </section>
        <p className="mt-6 text-center text-small text-graphite">
          {t.dashboard.noAccount}{' '}
          <Link href="/signup" className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
            {t.dashboard.signUpLink}
          </Link>
        </p>
        <p className="mt-1 text-center text-small text-graphite">{t.dashboard.loginCustomer}</p>
      </main>
    </div>
  );
}
