'use client';

import { passwordError } from '@qrprint/shared/accounts';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { adminApi, setAdminSession, type AdminSession } from '@/lib/admin-session';
import { Button, ErrorNote } from '../ui';
import { Card, errorText, field, labelCls } from './common';
import { AdminShell } from './shell';
import { PasswordInput } from '@/components/password-input';

export function AdminAccount() {
  return <AdminShell title="Your account">{(s) => <PasswordForm session={s} />}</AdminShell>;
}

function PasswordForm({ session }: { session: AdminSession }) {
  const router = useRouter();
  const first = useSearchParams().get('first') === '1' || session.admin.mustChangePassword;
  const [v, setV] = useState({ current: '', next: '', again: '' });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const rule = passwordError(v.next);
    if (rule) return setError(rule);
    if (v.next !== v.again) return setError('The two new passwords are different.');
    setBusy(true);
    try {
      const res = await adminApi<{ accessToken: string; admin: AdminSession['admin'] }>('/password', { method: 'POST', json: { currentPassword: v.current, newPassword: v.next } });
      setAdminSession({ token: res.accessToken, admin: res.admin });
      setV({ current: '', next: '', again: '' });
      if (first) {
        // A full load so the shell picks up the unlocked session.
        window.location.replace('/admin');
        return;
      }
      setDone(true);
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const input = (key: keyof typeof v, label: string, autoComplete: string) => (
    <label className="grid gap-1">
      <span className={labelCls}>{label}</span>
      <PasswordInput
        required
        autoComplete={autoComplete}
        value={v[key]}
        onChange={(e) => {
          setDone(false);
          setV({ ...v, [key]: e.target.value });
        }}
        className={field}
      />
    </label>
  );

  return (
    <div className="grid max-w-xl gap-5">
      <Card title={first ? 'Choose your own password' : 'Change password'} id="password">
        {first && <p className="mb-3 text-small text-graphite">You logged in with a temporary password. Choose your own to continue.</p>}
        <p className="mb-3 text-small text-graphite">
          Logged in as <span className="font-semibold text-toner">{session.admin.email}</span>
        </p>
        <form onSubmit={submit} className="grid gap-3">
          {input('current', first ? 'Temporary password' : 'Current password', 'current-password')}
          {input('next', 'New password', 'new-password')}
          {input('again', 'New password again', 'new-password')}
          <p className="text-small text-graphite">At least 8 characters. Other devices are signed out when you change it.</p>
          <div>
            <Button type="submit" busy={busy}>
              Change password
            </Button>
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
          {done && (
            <p role="status" className="text-small font-semibold">
              Password changed. Other devices were signed out.
            </p>
          )}
        </form>
      </Card>
    </div>
  );
}
