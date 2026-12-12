'use client';

import { MOBILE_PATTERN, normalizePhone, passwordError, slugError, slugify, TRIAL_DAYS } from '@qrprint/shared/accounts';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { Button, ErrorNote, InkStrip, Spinner } from './ui';

const s = t.signup;
const field = 'min-h-12 w-full rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink aria-[invalid=true]:border-magenta-ink';
type SlugState = { state: 'idle' | 'checking' | 'free' | 'bad'; message?: string };

/** Public sign-up: a shop and its owner. The shop waits for an admin to activate it. */
export function SignupForm({ siteUrl }: { siteUrl: string }) {
  const [form, setForm] = useState({ shopName: '', slug: '', address: '', ownerName: '', phone: '', password: '' });
  const [slugEdited, setSlugEdited] = useState(false);
  const [slug, setSlug] = useState<SlugState>({ state: 'idle' });
  const [accept, setAccept] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const check = useRef(0);

  const set = (k: keyof typeof form, v: string) =>
    setForm((f) => ({ ...f, [k]: v, ...(k === 'shopName' && !slugEdited ? { slug: slugify(v) } : {}) }));

  // Live "is this address free?", after typing stops.
  useEffect(() => {
    const value = form.slug;
    const problem = value ? slugError(value) : null;
    if (!value) return setSlug({ state: 'idle' });
    if (problem) return setSlug({ state: 'bad', message: problem });
    setSlug({ state: 'checking' });
    const id = ++check.current;
    const timer = setTimeout(() => {
      api<{ available: boolean; message: string | null }>(`/auth/slug-available?slug=${encodeURIComponent(value)}`)
        .then((r) => id === check.current && setSlug(r.available ? { state: 'free' } : { state: 'bad', message: r.message ?? undefined }))
        .catch(() => id === check.current && setSlug({ state: 'idle' }));
    }, 400);
    return () => clearTimeout(timer);
  }, [form.slug]);

  const errors = {
    shopName: form.shopName.trim().length < 2 ? 'Enter the shop name.' : null,
    slug: slug.state === 'bad' ? (slug.message ?? 'Choose another address.') : !form.slug ? 'Choose a web address.' : null,
    address: form.address.trim().length < 3 ? 'Enter the shop address.' : null,
    ownerName: !form.ownerName.trim() ? 'Enter your name.' : null,
    phone: MOBILE_PATTERN.test(normalizePhone(form.phone)) ? null : 'Use a 10-digit mobile number starting with 9.',
    password: passwordError(form.password, form.phone),
  };
  const show = (k: keyof typeof errors) => (touched[k] ? errors[k] : null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched({ shopName: true, slug: true, address: true, ownerName: true, phone: true, password: true });
    if (Object.values(errors).some(Boolean) || !accept) {
      setError(accept ? 'Check the fields marked in red.' : 'Accept the terms to sign up.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string }>('/auth/signup', { method: 'POST', json: { ...form, acceptTerms: true } });
      setDone(res.message);
      window.scrollTo({ top: 0 });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <main className="mx-auto max-w-xl px-4 pb-16 pt-10">
        <InkStrip />
        <h1 className="mt-5 font-display text-title font-semibold">{s.doneTitle}</h1>
        <p className="mt-3 text-lead">{form.shopName}</p>
        <ol className="mt-6 grid gap-3">
          {s.doneSteps.map((step, i) => (
            <li key={step} className="flex gap-3 rounded-sheet border border-hairline bg-sheet p-4">
              <span className="figures font-display text-lead font-semibold text-cyan-ink">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-small text-graphite">{s.trial(TRIAL_DAYS)}</p>
        <Link href="/dashboard/login" className="mt-8 inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
          {s.logIn}
        </Link>
      </main>
    );
  }

  const host = siteUrl.replace(/^https?:\/\//, '');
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
          <Field
            label={s.slug}
            error={touched.slug || form.slug ? (slug.state === 'bad' ? (slug.message ?? null) : show('slug')) : null}
            hint={
              <span className="flex flex-wrap items-center gap-x-2">
                <span className="break-all">{s.slugHint(`${host}/s/${form.slug || '…'}`)}</span>
                {slug.state === 'checking' && <span className="text-graphite">{s.slugChecking}</span>}
                {slug.state === 'free' && <span className="font-semibold text-cyan-ink">{s.slugFree}</span>}
              </span>
            }
          >
            <input
              className={field}
              value={form.slug}
              onChange={(e) => {
                setSlugEdited(true);
                set('slug', e.target.value.toLowerCase().replace(/\s+/g, '-'));
              }}
              onBlur={() => setTouched((x) => ({ ...x, slug: true }))}
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={slug.state === 'bad'}
            />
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
            <span className="flex gap-2">
              <input
                className={field}
                value={form.password}
                onChange={(e) => set('password', e.target.value)}
                onBlur={() => setTouched((x) => ({ ...x, password: true }))}
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                aria-invalid={!!show('password')}
              />
              <button type="button" onClick={() => setShowPassword((v) => !v)} className="min-h-12 flex-none rounded-sheet px-3 text-small font-semibold text-cyan-ink hover:bg-sheet" aria-pressed={showPassword}>
                {showPassword ? s.hidePassword : s.showPassword}
              </button>
            </span>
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
          <Link href="/dashboard/login" className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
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
