'use client';

import { WEEKDAYS, type OpenHours, type Weekday } from '@qrprint/shared/open-hours';
import { formatRupees } from '@qrprint/shared/price';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { clearSession, getSession, type Session } from '@/lib/session';
import { Button, ErrorNote, Spinner } from '../ui';
import { SidebarButton } from './shell';
import { ThemeToggle } from '../theme-toggle';

type Rule = { colorMode: 'bw' | 'color'; sides: 'single' | 'double'; pricePerPagePaisa: number };
interface ShopSettings {
  slug: string;
  name: string;
  address: string;
  phone: string;
  shopUrl: string;
  isOpen: boolean;
  takingOrders: boolean;
  openHours: OpenHours | null;
  allowPayAtPickup: boolean;
  payAtPickupLimitPaisa: number;
  minOrderPaisa: number;
  prices: Rule[];
  sizePrices: { paperSize: 'A3' | 'Legal'; colorMode: 'bw' | 'color'; sides: 'single' | 'double'; pricePerPagePaisa: number }[];
  layoutPrices: { layout: 'passport' | 'id_card'; colorMode: 'bw' | 'color'; pricePerPagePaisa: number }[];
  qrCodes: { id: string; label: string; enabled: boolean; imageUrl: string }[];
}

const s = t.settings;
const MAX_QR_BYTES = 2 * 1024 * 1024;
const LAYOUT_KEYS = [
  ['passport', 'bw'],
  ['passport', 'color'],
  ['id_card', 'bw'],
  ['id_card', 'color'],
] as const;
const SIZE_KEYS = (['A3', 'Legal'] as const).flatMap((size) =>
  (['bw', 'color'] as const).flatMap((c) => (['single', 'double'] as const).map((sd) => [size, c, sd] as const)),
);
const RULES: { colorMode: Rule['colorMode']; sides: Rule['sides'] }[] = [
  { colorMode: 'bw', sides: 'single' },
  { colorMode: 'bw', sides: 'double' },
  { colorMode: 'color', sides: 'single' },
  { colorMode: 'color', sides: 'double' },
];

/** "2" → 200, "1.5" → 150; null if it isn't a rupee amount. */
function toPaisa(v: string): number | null {
  const m = v.trim().match(/^(\d{1,5})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
const toRupees = (p: number) => (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

/** The owner's settings: shop details, opening hours, prices and payment. Each section saves on its own. */
export function Settings() {
  const router = useRouter();
  const [session, setSessionState] = useState<Session | null>(null);
  const [data, setData] = useState<ShopSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(
    (token: string) =>
      api<ShopSettings>('/shop/settings', { token })
        .then(setData)
        .catch((e) => {
          if (e instanceof ApiError && e.status === 401) {
            clearSession(e.message);
            router.replace('/login');
          } else setLoadError(e instanceof ApiError ? e.message : t.errors.generic);
        }),
    [router],
  );

  useEffect(() => {
    const ses = getSession();
    if (!ses) return router.replace('/login');
    setSessionState(ses);
    void load(ses.token);
  }, [load, router]);

  if (!session) return null;
  const isOwner = session.user.role === 'owner';

  return (
    <div className="min-h-dvh">
      <header className="border-b border-hairline bg-sheet">
        <div className="flex items-center gap-3 px-4 py-3 lg:px-6">
          <SidebarButton />
          <h1 className="min-w-0 truncate font-display text-lead font-semibold">
            {session.shop.name} <span className="font-normal text-graphite">/ {s.title}</span>
          </h1>
          <ThemeToggle className="ml-auto flex-none text-graphite hover:text-toner" />
        </div>
      </header>

      <main className="grid max-w-3xl gap-5 px-4 py-6 lg:px-6">
        {!isOwner && <ErrorNote>{s.ownerOnly}</ErrorNote>}
        {loadError && <ErrorNote>{loadError}</ErrorNote>}
        {!data && !loadError && (
          <p className="flex items-center gap-2 text-graphite">
            <Spinner /> …
          </p>
        )}
        {data && (
          <>
            <ShopSection token={session.token} data={data} onSaved={setData} />
            <HoursSection token={session.token} data={data} onSaved={setData} />
            <PricesSection token={session.token} data={data} onSaved={setData} />
            <PaymentSection token={session.token} data={data} onSaved={setData} />
          </>
        )}
      </main>
    </div>
  );
}

type SectionProps = { token: string; data: ShopSettings; onSaved: (d: ShopSettings) => void };

/** A sheet with a heading and its own Save button, state and error. */
function Section({ title, id, children, onSubmit, busy, error, saved, dirty }: {
  title: string;
  id: string;
  children: ReactNode;
  onSubmit: () => void;
  busy: boolean;
  error: string | null;
  saved: boolean;
  dirty: boolean;
}) {
  return (
    <section aria-labelledby={id} className="rounded-sheet border border-hairline bg-sheet">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSubmit();
        }}
        className="p-5"
      >
        <h2 id={id} className="font-display text-title font-semibold">
          {title}
        </h2>
        <div className="mt-4 grid gap-4">{children}</div>
        <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
          {error && <ErrorNote className="mr-auto">{error}</ErrorNote>}
          {saved && !dirty && (
            <span role="status" className="text-small font-semibold text-cyan-ink">
              {s.saved}
            </span>
          )}
          <Button type="submit" busy={busy} disabled={!dirty}>
            {busy && <Spinner />}
            {s.save}
          </Button>
        </div>
      </form>
    </section>
  );
}

function useSave(token: string, onSaved: (d: ShopSettings) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (path: string, method: 'PATCH' | 'PUT', json: unknown) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      onSaved(await api<ShopSettings>(path, { method, token, json }));
      setSaved(true);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, saved, save, setError };
}

const field = 'min-h-12 w-full rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink';
const labelText = 'text-small font-semibold text-graphite';

function ShopSection({ token, data, onSaved }: SectionProps) {
  const [form, setForm] = useState({ name: data.name, slug: data.slug, address: data.address, phone: data.phone });
  const { busy, error, saved, save } = useSave(token, onSaved);
  const dirty = form.name !== data.name || form.slug !== data.slug || form.address !== data.address || form.phone !== data.phone;
  const pageBase = data.shopUrl.slice(0, data.shopUrl.length - data.slug.length).replace(/^https?:\/\//, '');
  return (
    <Section title={s.shop.title} id="set-shop" busy={busy} error={error} saved={saved} dirty={dirty} onSubmit={() => void save('/shop/settings', 'PATCH', form)}>
      <p className="text-small text-graphite">
        {s.shop.hint}{' '}
        <a href={data.shopUrl} target="_blank" rel="noreferrer" className="font-semibold text-cyan-ink underline-offset-4 hover:underline">
          {s.shop.link}
        </a>
      </p>
      {(['name', 'address', 'phone'] as const).map((k) => (
        <label key={k} className="grid gap-1">
          <span className={labelText}>{s.shop[k]}</span>
          <input
            className={field}
            value={form[k]}
            inputMode={k === 'phone' ? 'tel' : undefined}
            maxLength={k === 'address' ? 160 : 80}
            onChange={(e) => setForm({ ...form, [k]: e.target.value })}
          />
        </label>
      ))}
      <label className="grid gap-1">
        <span className={labelText}>{s.shop.slug}</span>
        <span className="flex min-w-0 items-center rounded-sheet border border-hairline bg-sheet focus-within:border-cyan-ink">
          <span className="flex-none pl-3 text-small text-graphite">{pageBase}</span>
          <input
            className="min-h-12 w-full min-w-0 bg-transparent pr-3 text-base outline-none"
            value={form.slug}
            maxLength={40}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase().replace(/\s+/g, '-') })}
          />
        </span>
        {form.slug !== data.slug && <span className="text-small font-semibold text-toner">{s.shop.slugChanged}</span>}
      </label>
    </Section>
  );
}

const DEFAULT_DAY = { open: '09:00', close: '19:00' };

function HoursSection({ token, data, onSaved }: SectionProps) {
  const initial = (): Record<Weekday, { on: boolean; open: string; close: string }> =>
    Object.fromEntries(
      WEEKDAYS.map((d) => {
        const h = data.openHours?.[d];
        return [d, h ? { on: true, ...h } : { on: !data.openHours && d !== 'sat', ...DEFAULT_DAY }];
      }),
    ) as Record<Weekday, { on: boolean; open: string; close: string }>;
  const [use, setUse] = useState(!!data.openHours);
  const [days, setDays] = useState(initial);
  const { busy, error, saved, save } = useSave(token, onSaved);

  const value: OpenHours | null = use ? (Object.fromEntries(WEEKDAYS.map((d) => [d, days[d].on ? { open: days[d].open, close: days[d].close } : null])) as OpenHours) : null;
  // Compare day by day: the database hands the JSON back with its keys in another order.
  const sameDay = (a?: { open: string; close: string } | null, b?: { open: string; close: string } | null) => (!a && !b) || (!!a && !!b && a.open === b.open && a.close === b.close);
  const dirty = !value || !data.openHours ? value !== (data.openHours ?? null) : WEEKDAYS.some((d) => !sameDay(value[d], data.openHours?.[d]));
  const firstOpen = WEEKDAYS.find((d) => days[d].on);

  return (
    <Section title={s.hours.title} id="set-hours" busy={busy} error={error} saved={saved} dirty={dirty} onSubmit={() => void save('/shop/settings', 'PATCH', { openHours: value })}>
      <label className="flex min-h-11 items-center gap-3 font-semibold">
        <input type="checkbox" checked={use} onChange={(e) => setUse(e.target.checked)} className="h-5 w-5 accent-cyan-ink" />
        {s.hours.use}
      </label>
      <p className="-mt-2 text-small text-graphite">{use ? s.hours.on : s.hours.off}</p>
      {use && (
        <>
          <ul className="divide-y divide-hairline border-y border-hairline">
            {WEEKDAYS.map((d) => {
              const day = days[d];
              const name = s.hours.days[d];
              return (
                <li key={d} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
                  <label className="flex min-h-11 w-36 items-center gap-3">
                    <input
                      type="checkbox"
                      checked={day.on}
                      onChange={(e) => setDays({ ...days, [d]: { ...day, on: e.target.checked } })}
                      className="h-5 w-5 accent-cyan-ink"
                    />
                    <span className={day.on ? 'font-semibold' : 'text-graphite'}>{name}</span>
                  </label>
                  {day.on ? (
                    <span className="flex items-center gap-2">
                      <input
                        type="time"
                        step={900}
                        aria-label={s.hours.from(name)}
                        value={day.open}
                        onChange={(e) => setDays({ ...days, [d]: { ...day, open: e.target.value } })}
                        className="figures min-h-11 rounded-sheet border border-hairline bg-sheet px-2"
                      />
                      <span aria-hidden className="text-graphite">
                        –
                      </span>
                      <input
                        type="time"
                        step={900}
                        aria-label={s.hours.to(name)}
                        value={day.close}
                        onChange={(e) => setDays({ ...days, [d]: { ...day, close: e.target.value } })}
                        className="figures min-h-11 rounded-sheet border border-hairline bg-sheet px-2"
                      />
                    </span>
                  ) : (
                    <span className="text-small text-graphite">{s.hours.closed}</span>
                  )}
                </li>
              );
            })}
          </ul>
          {firstOpen && (
            <div>
              <Button
                type="button"
                variant="quiet"
                onClick={() => {
                  const { open, close } = days[firstOpen];
                  setDays(Object.fromEntries(WEEKDAYS.map((d) => [d, days[d].on ? { ...days[d], open, close } : days[d]])) as typeof days);
                }}
              >
                {s.hours.sameEveryDay}
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

function PricesSection({ token, data, onSaved }: SectionProps) {
  const rate = (c: Rule['colorMode'], sd: Rule['sides']) => data.prices.find((r) => r.colorMode === c && r.sides === sd)?.pricePerPagePaisa ?? 0;
  const initial = () => ({
    ...Object.fromEntries(RULES.map((r) => [`${r.colorMode}:${r.sides}`, toRupees(rate(r.colorMode, r.sides))])),
    min: toRupees(data.minOrderPaisa),
    // Blank A3/Legal price: that paper isn't offered.
    ...Object.fromEntries(
      SIZE_KEYS.map(([size, c, sd]) => {
        const p = data.sizePrices.find((r) => r.paperSize === size && r.colorMode === c && r.sides === sd)?.pricePerPagePaisa;
        return [`${size}:${c}:${sd}`, p == null ? '' : toRupees(p)];
      }),
    ),
    // Blank passport price: not offered in that colour. Blank ID card price: costs one page.
    ...Object.fromEntries(
      LAYOUT_KEYS.map(([layout, c]) => {
        const p = data.layoutPrices.find((r) => r.layout === layout && r.colorMode === c)?.pricePerPagePaisa;
        return [`${layout}:${c}`, p == null ? '' : toRupees(p)];
      }),
    ),
  });
  const [form, setForm] = useState<Record<string, string>>(initial);
  const { busy, error, saved, save, setError } = useSave(token, onSaved);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial());
  const bwOne = toPaisa(form['bw:single'] ?? '');

  const submit = () => {
    const rules = RULES.map((r) => ({ ...r, pricePerPagePaisa: toPaisa(form[`${r.colorMode}:${r.sides}`] ?? '') }));
    const min = toPaisa(form.min ?? '');
    if (min === null || rules.some((r) => r.pricePerPagePaisa === null)) return setError(s.prices.invalid);
    const layoutPrices = LAYOUT_KEYS.map(([layout, c]) => {
      const v = (form[`${layout}:${c}`] ?? '').trim();
      return { layout, colorMode: c, pricePerPagePaisa: v === '' ? null : toPaisa(v), typed: v !== '' };
    });
    if (layoutPrices.some((r) => r.typed && r.pricePerPagePaisa === null)) return setError(s.prices.invalid);
    const sizeRules = SIZE_KEYS.map(([paperSize, colorMode, sides]) => {
      const v = (form[`${paperSize}:${colorMode}:${sides}`] ?? '').trim();
      return { paperSize, colorMode, sides, pricePerPagePaisa: v === '' ? null : toPaisa(v), typed: v !== '' };
    });
    if (sizeRules.some((r) => r.typed && r.pricePerPagePaisa === null)) return setError(s.prices.invalid);
    void save('/shop/prices', 'PUT', { minOrderPaisa: min, rules, layoutPrices: layoutPrices.map(({ typed: _, ...r }) => r), sizeRules: sizeRules.map(({ typed: _, ...r }) => r) });
  };

  const input = (key: string, label: string) => (
    <span className="relative block">
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-graphite">
        Rs
      </span>
      <input
        aria-label={label}
        inputMode="decimal"
        value={form[key] ?? ''}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={`${field} figures pl-10 text-right font-semibold`}
      />
    </span>
  );

  return (
    <Section title={s.prices.title} id="set-prices" busy={busy} error={error} saved={saved} dirty={dirty} onSubmit={submit}>
      <p className="text-small text-graphite">{s.prices.hint}</p>
      <table className="w-full table-fixed border-separate border-spacing-x-2 border-spacing-y-2 -mx-2">
        <thead>
          <tr className="text-left text-small text-graphite">
            <th className="w-24 font-normal" />
            <th className="font-semibold">{s.prices.oneSide}</th>
            <th className="font-semibold">{s.prices.bothSides}</th>
          </tr>
        </thead>
        <tbody>
          {(['bw', 'color'] as const).map((c) => {
            const kind = c === 'bw' ? s.prices.bw : s.prices.colour;
            return (
              <tr key={c}>
                <th scope="row" className="text-left font-semibold">
                  {kind}
                </th>
                <td>{input(`${c}:single`, s.prices.rateLabel(kind, s.prices.oneSide))}</td>
                <td>{input(`${c}:double`, s.prices.rateLabel(kind, s.prices.bothSides))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {(['A3', 'Legal'] as const).map((size) => (
        <fieldset key={size} className="grid gap-2">
          <legend className="font-semibold">{s.prices.sizeTitle(size)}</legend>
          <p className="text-small text-graphite">{s.prices.sizeHint(size)}</p>
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            {(['bw', 'color'] as const).flatMap((c) =>
              (['single', 'double'] as const).map((sd) => {
                const label = `${c === 'bw' ? s.prices.bw : s.prices.colour}, ${sd === 'single' ? s.prices.oneSide : s.prices.bothSides}`;
                return (
                  <label key={`${c}:${sd}`} className="grid gap-1">
                    <span className={labelText}>{label}</span>
                    {input(`${size}:${c}:${sd}`, s.prices.sizeLabel(size, label))}
                  </label>
                );
              }),
            )}
          </div>
        </fieldset>
      ))}
      {(['passport', 'id_card'] as const).map((layout) => (
        <fieldset key={layout} className="grid gap-2">
          <legend className="font-semibold">{s.prices.layoutTitle[layout]}</legend>
          <p className="text-small text-graphite">{s.prices.layoutHint[layout]}</p>
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            {(['bw', 'color'] as const).map((c) => {
              const kind = c === 'bw' ? s.prices.bw : s.prices.colour;
              return (
                <label key={c} className="grid gap-1">
                  <span className={labelText}>{kind}</span>
                  {input(`${layout}:${c}`, s.prices.layoutLabel(s.prices.layoutTitle[layout], kind))}
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
      <label className="grid gap-1 sm:max-w-60">
        <span className={labelText}>{s.prices.minOrder}</span>
        {input('min', s.prices.minOrder)}
        <span className="text-small text-graphite">{s.prices.minOrderHint}</span>
      </label>
      {bwOne !== null && <p className="text-small text-graphite">{s.prices.example(10, formatRupees(bwOne * 10))}</p>}
    </Section>
  );
}

function PaymentSection({ token, data, onSaved }: SectionProps) {
  const [pickup, setPickup] = useState({ on: data.allowPayAtPickup, limit: toRupees(data.payAtPickupLimitPaisa) });
  const { busy, error, saved, save, setError } = useSave(token, onSaved);
  const dirty = pickup.on !== data.allowPayAtPickup || toPaisa(pickup.limit) !== data.payAtPickupLimitPaisa;

  return (
    <Section
      title={s.payment.title}
      id="set-payment"
      busy={busy}
      error={error}
      saved={saved}
      dirty={dirty}
      onSubmit={() => {
        const limit = toPaisa(pickup.limit);
        if (limit === null) return setError(s.prices.invalid);
        void save('/shop/settings', 'PATCH', { allowPayAtPickup: pickup.on, payAtPickupLimitPaisa: limit });
      }}
    >
      <QrCodes token={token} data={data} onSaved={onSaved} />

      <div className="border-t border-hairline pt-4">
        <h3 className="font-display text-lead font-semibold">{s.payment.pickupTitle}</h3>
        <label className="mt-2 flex min-h-11 items-center gap-3 font-semibold">
          <input type="checkbox" checked={pickup.on} onChange={(e) => setPickup({ ...pickup, on: e.target.checked })} className="h-5 w-5 accent-cyan-ink" />
          {s.payment.pickupUse}
        </label>
        <p className="text-small text-graphite">{s.payment.pickupHint}</p>
        {pickup.on && (
          <label className="mt-3 grid gap-1 sm:max-w-60">
            <span className={labelText}>{s.payment.limit}</span>
            <span className="relative block">
              <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-graphite">
                Rs
              </span>
              <input
                inputMode="decimal"
                value={pickup.limit}
                onChange={(e) => setPickup({ ...pickup, limit: e.target.value })}
                className={`${field} figures pl-10 text-right font-semibold`}
              />
            </span>
            <span className="text-small text-graphite">{s.payment.limitHint}</span>
          </label>
        )}
      </div>
    </Section>
  );
}

/** QR codes save immediately (upload, rename, show/hide, remove); they are not part of the section's Save. */
function QrCodes({ token, data, onSaved }: SectionProps) {
  const [label, setLabel] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const run = async (key: string, fn: () => Promise<ShopSettings>) => {
    setBusy(key);
    setError(null);
    try {
      onSaved(await fn());
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const upload = async () => {
    if (!file) return;
    if (file.size > MAX_QR_BYTES) return setError(s.payment.tooBig);
    const body = new FormData();
    body.set('label', label);
    body.set('image', file);
    if (await run('add', () => api<ShopSettings>('/shop/qr-codes', { method: 'POST', token, body }))) {
      setLabel('');
      setFile(null);
      setInputKey((k) => k + 1);
    }
  };

  return (
    <div>
      <h3 className="font-display text-lead font-semibold">{s.payment.qrTitle}</h3>
      <p className="mt-1 text-small text-graphite">{s.payment.qrHint}</p>

      {data.qrCodes.length === 0 ? (
        <p className="mt-3 text-small text-graphite">{s.payment.noQr}</p>
      ) : (
        <ul className="mt-3 grid gap-3 sm:grid-cols-2">
          {data.qrCodes.map((q) => (
            <li key={q.id} className={`flex gap-3 rounded-sheet border border-hairline p-3 ${q.enabled ? '' : 'bg-paper'}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed R2 URL */}
              <img src={q.imageUrl} alt={`${q.label} QR code`} className={`h-24 w-24 flex-none rounded-sheet border border-hairline object-contain bg-[#fff] ${q.enabled ? '' : 'opacity-40'}`} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="truncate font-semibold">{q.label}</p>
                <label className="flex min-h-11 items-center gap-2 text-small">
                  <input
                    type="checkbox"
                    checked={q.enabled}
                    disabled={!!busy}
                    onChange={(e) => void run(q.id, () => api<ShopSettings>(`/shop/qr-codes/${q.id}`, { method: 'PATCH', token, json: { enabled: e.target.checked } }))}
                    className="h-5 w-5 accent-cyan-ink"
                  />
                  {q.enabled ? s.payment.shown : s.payment.hidden}
                </label>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => window.confirm(s.payment.removeConfirm(q.label)) && void run(q.id, () => api<ShopSettings>(`/shop/qr-codes/${q.id}`, { method: 'DELETE', token }))}
                  className="mt-auto self-start text-small text-graphite underline-offset-4 hover:underline"
                >
                  {busy === q.id ? <Spinner className="h-3 w-3" /> : s.payment.remove}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-3 rounded-sheet border border-dashed border-graphite/50 p-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end">
        <label className="grid gap-1">
          <span className={labelText}>{s.payment.label}</span>
          <input list="qr-labels" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} className={field} />
          <datalist id="qr-labels">
            {['Fonepay', 'eSewa', 'Khalti', 'IME Pay', 'Bank'].map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </label>
        <label className="grid gap-1">
          <span className={labelText}>{s.payment.image}</span>
          <input
            key={inputKey}
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="min-h-12 text-small file:mr-3 file:min-h-10 file:rounded-sheet file:border file:border-hairline file:bg-sheet file:px-3 file:font-semibold"
          />
        </label>
        <Button type="button" variant="outline" busy={busy === 'add'} disabled={!file || !label.trim()} onClick={() => void upload()}>
          {busy === 'add' && <Spinner />}
          {s.payment.add}
        </Button>
      </div>
      {error && <ErrorNote className="mt-2">{error}</ErrorNote>}
    </div>
  );
}
