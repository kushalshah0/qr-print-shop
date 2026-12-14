'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, ErrorNote, InkStrip, Spinner } from '@/components/ui';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { setAdminSession, takeAdminSignedOutReason, type AdminSession } from '@/lib/admin-session';
import { PasswordInput } from '@/components/password-input';

const field = 'min-h-12 rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink';

export default function AdminLoginPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const reason = takeAdminSignedOutReason();
    if (reason) setError(reason);
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ accessToken: string; admin: AdminSession['admin'] }>('/admin/auth/login', {
        method: 'POST',
        json: { email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') },
      });
      setAdminSession({ token: res.accessToken, admin: res.admin });
      router.replace(res.admin.mustChangePassword ? '/admin/account?first=1' : '/admin');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.errors.generic);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-sm px-4 pt-16">
      <InkStrip />
      <h1 className="mt-5 font-display text-title font-semibold">Admin login</h1>
      <p className="mt-1 text-small text-graphite">For the people who run QR Print. Shops log in at /dashboard.</p>
      <form onSubmit={submit} className="mt-6 grid gap-4">
        <label className="grid gap-1.5">
          <span className="text-small font-semibold text-graphite">Email</span>
          <input name="email" type="email" autoComplete="username" required className={field} />
        </label>
        <label className="grid gap-1.5">
          <span className="text-small font-semibold text-graphite">Password</span>
          <PasswordInput name="password" autoComplete="current-password" required className={field} />
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" busy={busy}>
          {busy && <Spinner />}
          {busy ? 'Logging in' : 'Log in'}
        </Button>
      </form>
    </main>
  );
}
