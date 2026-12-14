'use client';

import { MOBILE_PATTERN, normalizePhone, passwordError, TRIAL_DAYS } from '@qrprint/shared/accounts';
import Link from 'next/link';
import { useState, type FormEvent, type ReactNode } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { Button, ErrorNote, InkStrip, Spinner } from './ui';
import { PasswordInput } from '@/components/password-input';

const s = t.signup;
const field = 'min-h-12 w-full rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink aria-[invalid=true]:border-magenta-ink';

/** Public sign-up: a shop and its owner. The shop waits for an admin to activate it. */
export function SignupForm({ siteUrl }: { siteUrl: string }) {
  const [form, setForm] = useState({ shopName: '', address: '', ownerName: '', phone: '', password: '' });
  const [accept, setAccept] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ message: string; slug: string } | null>(null);

  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const errors = {
    shopName: form.shopName.trim().length < 2 ? 'Enter the shop name.' : null,
    address: form.address.trim().length < 3 ? 'Enter the shop address.' : null,
    ownerName: !form.ownerName.trim() ? 'Enter your name.' : null,
    phone: MOBILE_PATTERN.test(normalizePhone(form.phone)) ? null : 'Use a 10-digit mobile number starting with 9.',
    password: passwordError(form.password, form.phone),
  };
  const show = (k: keyof typeof errors) => (touched[k] ? errors[k] : null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched({ shopName: true, address: true, ownerName: true, phone: true, password: true });
    if (Object.values(errors).some(Boolean) || !accept) {
      setError(accept ? 'Check the fields marked in red.' : 'Accept the terms to sign up.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string; shop: { slug: string } }>('/auth/signup', { method: 'POST', json: { ...form, acceptTerms: true } });
      setDone({ message: res.message, slug: res.shop.slug });
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  const host = siteUrl.replace(/^https?:\/\//, '');
  if (done) {
    return (
      <main className="mx-auto max-w-xl px-4 pb-16 pt-10">
        <InkStrip />
        <h1 className="mt-5 font-display text-title font-semibold">{s.doneTitle}</h1>
        <p className="mt-3 text-lead">{form.shopName}</p>
        <p className="mt-1 break-all text-small text-graphite">{s.yourPage(`${host}/s/${done.slug}`)}</p>
        <ol className="mt-6 grid gap-3">
          {s.doneSteps.map((step, i) => (
            <li key={step} className="flex gap-3 rounded-sheet border border-hairline bg-sheet p-4">
              <span className="figures font-display text-lead font-semibold text-cyan-ink">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-small text-graphite">{s.trial(TRIAL_DAYS)}</p>
        <Link href="/login" className="mt-8 inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
          {s.logIn}
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl px-4 pb-16 pt-10">
      <InkStrip />
      <h1 className="mt-5 font-display text-title font-semibold">{s.title}</h1>
      <p className="mt-3 text-base text-graphite">{s.intro}</p>

      <form onSubmit={submit} noValidate className="mt-8 grid gap-8">
        <fieldset className="grid gap-4">
          <legend className="mb-1 font-display text-lead font-semibold">{s.shopSection}</legend>
          <Field label={s.shopName} error={show('shopName')}>
            <input className={field} value={form.shopName} onChange={(e) => set('shopName', e.target.value)} onBlur={() => setTouched((x) => ({ ...x, shopName: true }))} autoComplete="organization" aria-invalid={!!show('shopName')} />
          </Field>
          <Field label={s.address} hint={s.addressHint} error={show('address')}>
            <input className={field} value={form.address} onChange={(e) => set('address', e.target.value)} onBlur={() => setTouched((x) => ({ ...x, address: true }))} autoComplete="street-address" aria-invalid={!!show('address')} />
          </Field>
        </fieldset>

        <fieldset className="grid gap-4">
          <legend className="mb-1 font-display text-lead font-semibold">{s.ownerSection}</legend>
          <Field label={s.ownerName} error={show('ownerName')}>
            <input className={field} value={form.ownerName} onChange={(e) => set('ownerName', e.target.value)} onBlur={() => setTouched((x) => ({ ...x, ownerName: true }))} autoComplete="name" aria-invalid={!!show('ownerName')} />
          </Field>
          <Field label={s.phone} hint={s.phoneHint} error={show('phone')}>
            <input className={field} value={form.phone} onChange={(e) => set('phone', e.target.value)} onBlur={() => setTouched((x) => ({ ...x, phone: true }))} type="tel" inputMode="tel" autoComplete="tel" aria-invalid={!!show('phone')} />
          </Field>
          <Field label={s.password} hint={s.passwordHint} error={show('password')}>
            <PasswordInput
              className={field}
              value={form.password}
              onChange={(e) => set('password', e.target.value)}
              onBlur={() => setTouched((x) => ({ ...x, password: true }))}
              autoComplete="new-password"
              aria-invalid={!!show('password')}
            />
          </Field>
        </fieldset>

        <label className="flex items-start gap-3">
          <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} className="mt-1 h-5 w-5 flex-none accent-cyan-ink" />
          <span>
            {s.accept}{' '}
            <a href="/terms" target="_blank" className="font-semibold text-cyan-ink underline underline-offset-4">
              {s.terms}
            </a>{' '}
            {s.and}{' '}
            <a href="/privacy" target="_blank" className="font-semibold text-cyan-ink underline underline-offset-4">
              {s.privacy}
            </a>
            .
          </span>
        </label>

        {error && <ErrorNote>{error}</ErrorNote>}
        <Button type="submit" busy={busy}>
          {busy && <Spinner />}
          {busy ? s.submitting : s.submit}
        </Button>
        <p className="text-small text-graphite">
          {s.haveAccount}{' '}
          <Link href="/login" className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
            {s.logIn}
          </Link>
        </p>
      </form>
    </main>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-small font-semibold text-graphite">{label}</span>
      {children}
      {error ? <span className="text-small font-semibold text-magenta-ink">{error}</span> : hint ? <span className="text-small text-graphite">{hint}</span> : null}
    </label>
  );
}
