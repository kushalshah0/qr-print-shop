'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, ErrorNote, InkStrip, Spinner } from '@/components/ui';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { Session, setSession, takeSignedOutReason } from '@/lib/session';

export default function LoginPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Why the last session ended (suspended, password reset, login turned off), shown once.
  useEffect(() => {
    const reason = takeSignedOutReason();
    if (reason) setError(reason);
  }, []);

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
    <main className="mx-auto max-w-sm px-4 pt-16">
      <InkStrip />
      <h1 className="mt-5 font-display text-title font-semibold">{t.dashboard.loginTitle}</h1>
      <form onSubmit={submit} className="mt-6 grid gap-4">
        <label className="grid gap-1.5">
          <span className="text-small font-semibold text-graphite">{t.dashboard.phone}</span>
          <input name="phone" type="tel" inputMode="tel" autoComplete="username" required className="min-h-12 rounded-sheet border border-hairline bg-sheet px-3 text-lead" />
        </label>
        <label className="grid gap-1.5">
          <span className="text-small font-semibold text-graphite">{t.dashboard.password}</span>
          <input name="password" type="password" autoComplete="current-password" required className="min-h-12 rounded-sheet border border-hairline bg-sheet px-3 text-lead" />
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" busy={busy}>
          {busy && <Spinner />}
          {busy ? t.dashboard.loggingIn : t.dashboard.logIn}
        </Button>
      </form>
      <p className="mt-6 text-small text-graphite">
        {t.dashboard.noAccount}{' '}
        <Link href="/signup" className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
          {t.dashboard.signUpLink}
        </Link>
      </p>
    </main>
  );
}
