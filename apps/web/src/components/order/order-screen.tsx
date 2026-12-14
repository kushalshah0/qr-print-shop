'use client';

import { formatRupees } from '@qrprint/shared/price';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import type { OrderView } from '@/lib/types';
import { useOrder } from '@/lib/use-order';
import { PolicyLinks } from '@/components/policy-page';
import { ThemeToggle } from '@/components/theme-toggle';
import { ACCEPT, forgetOrder, precheck, recentOrders, rememberOrder, takeFiles, uploadFile } from '@/lib/uploads';
import { BottomBar, Button, ErrorNote, InkStrip, Spinner } from '../ui';
import { FileOptions, FileRow, UploadingRow } from './file-row';
import { IdCardStep } from './id-card-step';
import { PickupSlip, SlipTone } from './pickup-slip';
import { ReadyAlert } from './ready-alert';

interface LocalUpload {
  key: string;
  name: string;
  pct: number;
  error: string | null;
}

const message = (e: unknown) => (e instanceof ApiError ? e.message : t.errors.generic);

export function OrderScreen({ slug, orderId, step }: { slug: string; orderId: string; step: string | null }) {
  const { order, apply, gone, error, live } = useOrder(orderId);

  useEffect(() => {
    if (!order) return;
    if (order.status === 'completed' || order.status === 'expired') forgetOrder(slug, order.id);
    else if (!recentOrders(slug).some((o) => o.id === order.id)) rememberOrder(slug, order);
  }, [order, slug]);

  if (gone) {
    return (
      <Shell slug={slug}>
        <p className="mt-6 text-lead">{t.errors.gone}</p>
        <a href={`/s/${slug}`} className="mt-4 inline-flex min-h-11 items-center font-semibold text-cyan-ink underline">
          {t.status.newOrder}
        </a>
      </Shell>
    );
  }
  if (!order) {
    return (
      <Shell slug={slug}>
        {error ? <ErrorNote className="mt-6">{error}</ErrorNote> : <Spinner className="mt-8 text-graphite" />}
      </Shell>
    );
  }

  const offline = !live && <p className="mb-3 text-small text-graphite">{t.status.offline}</p>;

  if (order.status === 'draft') {
    if (step === 'pay') return <PayChoice order={order} apply={apply} />;
    if (step === 'idcard') {
      return (
        <Shell slug={order.shop.slug} shopName={order.shop.name}>
          <IdCardStep order={order} apply={apply} />
        </Shell>
      );
    }
    return <FilesStep order={order} apply={apply} />;
  }
  if (order.status === 'awaiting_payment' && order.paymentMethod === 'static_qr') {
    return <QrPay order={order} apply={apply} banner={offline} />;
  }
  return <StatusStep order={order} banner={offline} />;
}

/** Privacy and terms links only on the last screen, the pickup slip (`footer`). */
function Shell({ slug, shopName, footer = false, children }: { slug: string; shopName?: string; footer?: boolean; children: React.ReactNode }) {
  return (
    <main className={`mx-auto max-w-xl px-4 pt-6 md:pt-12 ${footer ? '' : 'pb-28'}`}>
      <div className="flex items-center justify-between gap-3">
        <a href={`/s/${slug}`} className="inline-flex min-h-11 min-w-0 items-center gap-3 text-small font-semibold text-graphite">
          <InkStrip className="flex-none" />
          <span className="truncate">{shopName ?? t.files.back}</span>
        </a>
        <ThemeToggle />
      </div>
      {children}
      {footer && <PolicyLinks className="mb-10" theme={false} />}
    </main>
  );
}

/* Screens 2 and 3: upload, then options per file. */
function FilesStep({ order, apply }: { order: OrderView; apply: (o: OrderView) => void }) {
  const router = useRouter();
  const [uploads, setUploads] = useState<LocalUpload[]>([]);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);

  const startUploads = useCallback(
    (files: File[]) => {
      const live = order.files.filter((f) => f.status !== 'rejected').length;
      if (live + files.length > 10) {
        setError(t.files.tooMany);
        files = files.slice(0, Math.max(0, 10 - live));
      } else setError(null);

      for (const file of files) {
        const key = `${file.name}-${file.size}-${Math.random()}`;
        const problem = precheck(file);
        setUploads((u) => [...u, { key, name: file.name, pct: 0, error: problem }]);
        if (problem) continue;
        uploadFile(order.id, file, (pct) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))))
          .then((o) => {
            apply(o);
            setUploads((u) => u.filter((x) => x.key !== key));
          })
          .catch((e) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: message(e) } : x))));
      }
    },
    [order.id, order.files, apply],
  );

  // Files picked on the shop page.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const files = takeFiles(order.id);
    if (files.length) startUploads(files);
  }, [order.id, startUploads]);

  // Only the newest response is shown; the live stream delivers the settled state anyway.
  const seq = useRef(0);
  async function change(fileId: string, opts: FileOptions): Promise<string | null> {
    const mine = ++seq.current;
    try {
      const o = await api<OrderView>(`/orders/${order.id}/files/${fileId}`, { method: 'PATCH', json: opts });
      if (mine === seq.current) apply(o);
      return null;
    } catch (e) {
      return message(e);
    }
  }

  async function remove(fileId: string) {
    try {
      apply(await api<OrderView>(`/orders/${order.id}/files/${fileId}`, { method: 'DELETE' }));
    } catch (e) {
      setError(message(e));
    }
  }

  const files = order.files.filter((f) => f.status !== 'uploading');
  const subtotal = files.reduce((s, f) => s + (f.status === 'processed' ? f.pricePaisa : 0), 0);
  const busy = uploads.some((u) => !u.error) || files.some((f) => f.status === 'processing');
  const usable = files.filter((f) => f.status === 'processed' && !f.error);
  const blocked = files.some((f) => f.status === 'processed' && f.error);
  const canContinue = !busy && usable.length > 0 && !blocked;

  return (
    <Shell slug={order.shop.slug} shopName={order.shop.name}>
      <h1 className="mt-4 font-display text-title font-semibold">{t.files.title}</h1>
      <p className="mt-1 text-small text-graphite">{t.files.limits}</p>
      <p className="mt-1 text-small text-graphite">
        {t.files.privacy}{' '}
        <a href="/privacy" target="_blank" className="font-semibold text-cyan-ink underline underline-offset-4">
          {t.files.privacyLink}
        </a>
      </p>

      <ul className="mt-5 divide-y divide-hairline rounded-sheet border border-hairline bg-sheet">
        {files.map((f) => (
          <FileRow key={f.id} file={f} layoutPrices={order.layoutPrices} pagePrices={order.pagePrices} colourPrinter={order.colourPrinter} onChange={(opts) => change(f.id, opts)} onRemove={() => remove(f.id)} />
        ))}
        {uploads.map((u) => (
          <UploadingRow key={u.key} name={u.name} pct={u.pct} error={u.error} onDismiss={() => setUploads((x) => x.filter((y) => y.key !== u.key))} />
        ))}
        {files.length === 0 && uploads.length === 0 && <li className="px-4 py-6 text-graphite">{t.files.empty}</li>}
      </ul>

      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          if (e.target.files) startUploads(Array.from(e.target.files));
          e.target.value = '';
        }}
      />
      <div className="mt-2 flex flex-wrap gap-x-6">
        <Button variant="quiet" onClick={() => input.current?.click()}>
          + {t.files.addMore}
        </Button>
        <Button variant="quiet" onClick={() => router.push(`/s/${order.shop.slug}/o/${order.id}?step=idcard`)}>
          {t.idCard.addButton}
        </Button>
      </div>

      <BottomBar>
        <div className="min-w-0 flex-1">
          <p className="text-small text-graphite">{t.files.total}</p>
          <p id="order-total" className="figures text-title font-semibold" aria-live="polite">
            {formatRupees(order.totalPaisa)}
          </p>
          {order.totalPaisa > subtotal && subtotal > 0 && <p className="text-small text-graphite">{t.files.minApplied(order.totalPaisa)}</p>}
        </div>
        <Button
          disabled={!canContinue}
          title={busy ? t.files.waitChecking : undefined}
          onClick={() => router.push(`/s/${order.shop.slug}/o/${order.id}?step=pay`)}
        >
          {busy && <Spinner />}
          {t.files.continue}
        </Button>
      </BottomBar>
    </Shell>
  );
}

/* Screen 4: how to pay. */
function PayChoice({ order, apply }: { order: OrderView; apply: (o: OrderView) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(choice: 'qr' | 'counter' | 'pickup') {
    setBusy(choice);
    setError(null);
    try {
      const o = await api<OrderView>(`/orders/${order.id}/checkout`, { method: 'POST', json: { choice } });
      apply(o);
      router.replace(`/s/${order.shop.slug}/o/${order.id}`);
    } catch (e) {
      setError(message(e));
      setBusy(null);
    }
  }

  const pickup = order.payAtPickup;
  const pickupAllowed = pickup && order.totalPaisa <= pickup.limitPaisa;
  const options: { id: 'qr' | 'counter' | 'pickup'; title: string; note: string; disabled?: boolean }[] = [
    { id: 'qr', title: t.pay.qr, note: order.qrLabels.length ? t.pay.qrNote(order.qrLabels) : t.pay.noQr, disabled: order.qrLabels.length === 0 },
    { id: 'counter', title: t.pay.counter, note: t.pay.counterNote },
  ];
  if (pickup) {
    options.push({ id: 'pickup', title: t.pay.pickup, note: pickupAllowed ? t.pay.pickupNote : t.pay.pickupOver(pickup.limitPaisa), disabled: !pickupAllowed });
  }

  return (
    <Shell slug={order.shop.slug} shopName={order.shop.name}>
      <h1 className="mt-4 font-display text-title font-semibold">{t.pay.title}</h1>
      <p className="figures mt-2 text-title">{formatRupees(order.totalPaisa)}</p>

      <ul className="mt-5 divide-y divide-hairline rounded-sheet border border-hairline bg-sheet">
        {options.map((o) => (
          <li key={o.id}>
            <button
              className="flex min-h-[72px] w-full items-center gap-4 px-4 py-4 text-left hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!!busy || o.disabled}
              onClick={() => choose(o.id)}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-lead font-semibold">{o.title}</span>
                <span className="mt-0.5 block text-small text-graphite">{o.note}</span>
              </span>
              {busy === o.id ? (
                <Spinner className="text-cyan-ink" />
              ) : (
                <span aria-hidden className="text-small font-semibold text-cyan-ink">
                  {t.pay.choose}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
      <Button variant="quiet" className="mt-3" onClick={() => router.push(`/s/${order.shop.slug}/o/${order.id}`)}>
        {t.pay.backToFiles}
      </Button>
    </Shell>
  );
}

/* Screen 4, paying by the shop's own QR. */
function QrPay({ order, apply, banner }: { order: OrderView; apply: (o: OrderView) => void; banner: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qrIndex, setQrIndex] = useState(0);
  const qr = order.qrCodes[qrIndex] ?? order.qrCodes[0];

  async function post(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      apply(await api<OrderView>(`/orders/${order.id}/${path}`, { method: 'POST', json }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell slug={order.shop.slug} shopName={order.shop.name}>
      {banner}
      <h1 className="mt-4 font-display text-title font-semibold">{t.pay.payTo(order.totalPaisa, order.shop.name)}</h1>
      {order.customerMessage && <ErrorNote className="mt-3 text-base">{order.customerMessage}</ErrorNote>}

      <div className="mt-5 rounded-sheet border border-hairline bg-sheet p-4">
        {order.qrCodes.length > 1 && (
          <div className="mb-4 flex gap-2" role="tablist" aria-label="Payment QR">
            {order.qrCodes.map((q, i) => (
              <button
                key={q.id}
                role="tab"
                aria-selected={i === qrIndex}
                className={`min-h-11 rounded-sheet px-3 text-small font-semibold ${i === qrIndex ? 'bg-toner text-white' : 'border border-hairline text-graphite'}`}
                onClick={() => setQrIndex(i)}
              >
                {q.label}
              </button>
            ))}
          </div>
        )}
        {qr && (
          <figure>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr.imageUrl} alt={`${order.shop.name} ${qr.label} payment QR`} className="mx-auto aspect-square w-full max-w-[280px] bg-[#fff]" />
            <figcaption className="mt-2 text-center text-small font-semibold text-graphite">{qr.label}</figcaption>
          </figure>
        )}
        <ol className="mt-5 grid gap-3 text-base">
          <li>1. {t.pay.step1}</li>
          <li>2. {t.pay.step2(order.totalPaisa)}</li>
          <li>
            3. {t.pay.step3}{' '}
            <strong className="figures whitespace-nowrap text-lead font-bold text-magenta-ink">{order.pickupCode}</strong>
          </li>
        </ol>
      </div>
      <p className="mt-3 text-small text-graphite">{t.pay.screenshotNote}</p>
      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
      <Button variant="quiet" className="mt-2" disabled={busy} onClick={() => post('checkout', { choice: 'counter' })}>
        {t.pay.switchToCounter}
      </Button>

      <BottomBar>
        <p className="figures text-title font-semibold">{formatRupees(order.totalPaisa)}</p>
        <Button className="flex-1" busy={busy} onClick={() => post('claim-paid')}>
          {busy && <Spinner />}
          {t.pay.paid}
        </Button>
      </BottomBar>
    </Shell>
  );
}

/* Screen 5: pickup code and live status. */
function StatusStep({ order, banner }: { order: OrderView; banner: React.ReactNode }) {
  const atPickup = order.paymentMode === 'pay_at_pickup';
  const label = statusLabel(order);
  const tone: SlipTone = order.status === 'ready' ? 'ready' : order.status === 'completed' || order.status === 'expired' ? 'closed' : 'waiting';

  const pages = order.files.reduce((s, f) => s + (f.status !== 'rejected' ? f.billablePages * f.copies : 0), 0);
  const colours = new Set(order.files.filter((f) => f.status !== 'rejected').map((f) => f.colorMode));
  const colour = colours.size > 1 ? `${t.shop.bw} + ${t.shop.colour}` : colours.has('color') ? t.shop.colour : t.shop.bw;
  const paidLabel = order.paymentStatus === 'paid' ? t.status.paidLabel : order.paymentStatus === 'written_off' ? t.status.writtenOffLabel : t.status.unpaidLabel;

  useEffect(() => {
    document.title = `${order.pickupCode} · ${label}`;
  }, [order.pickupCode, label]);

  return (
    <Shell slug={order.shop.slug} shopName={order.shop.name} footer>
      <div className="mt-2">{banner}</div>
      <PickupSlip
        orderId={order.id}
        code={order.pickupCode}
        tone={tone}
        label={label}
        badge={
          <span
            className={`rounded-full border px-3 py-0.5 text-small font-semibold ${order.paymentStatus === 'paid' ? 'border-cyan-ink/40 text-cyan-ink' : 'border-hairline text-graphite'}`}
          >
            {paidLabel}
          </span>
        }
      >
        {order.status === 'payment_claimed' && <p className="mt-1 text-small text-graphite">{t.pay.screenshotNote}</p>}
        {order.status === 'ready' && <p className="mt-1 text-small text-graphite">{t.status.sayCode}</p>}
        <Progress order={order} />
        <div className="slip-tear my-5" />
        <p className="figures text-base">{t.status.summary(pages, colour, order.totalPaisa)}</p>
      </PickupSlip>

      {order.customerMessage && <ErrorNote className="mt-4 text-base">{order.customerMessage}</ErrorNote>}


      {atPickup && order.status === 'ready' && order.paymentStatus === 'unpaid' && (
        <div className="mt-5 rounded-sheet border border-hairline bg-sheet p-4">
          <p className="font-semibold">{t.status.payOnPickup(order.totalPaisa)}</p>
          {order.qrCodes[0] && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={order.qrCodes[0].imageUrl} alt={`${order.shop.name} ${order.qrCodes[0].label} payment QR`} className="mx-auto mt-3 aspect-square w-full max-w-[220px] bg-[#fff]" />
          )}
        </div>
      )}

      {order.status === 'completed' || order.status === 'expired' ? (
        <a
          href={`/s/${order.shop.slug}`}
          className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-sheet border border-hairline bg-sheet px-5 font-semibold text-toner hover:border-graphite"
        >
          {t.status.newOrder}
        </a>
      ) : (
        <>
          {order.status !== 'ready' && <ReadyAlert orderId={order.id} />}
          <p className="mt-6 text-small text-graphite">{t.status.keepPage}</p>
        </>
      )}
    </Shell>
  );
}

function statusLabel(o: OrderView): string {
  switch (o.status) {
    case 'awaiting_payment':
      return o.paymentMethod === 'counter' ? t.status.awaitingCounter(o.totalPaisa) : t.status.awaitingQr;
    case 'payment_claimed':
      return t.status.claimed;
    case 'queued':
      return t.status.queued(o.queuePosition);
    case 'printing':
      return t.status.printing;
    case 'ready':
      return t.status.ready;
    case 'completed':
      return t.status.completed;
    case 'failed':
      return t.status.failed;
    default:
      return t.status.expired;
  }
}

/** Paid → Queued → Printing → Ready, as four short ink segments. */
function Progress({ order }: { order: OrderView }) {
  const order_ = ['awaiting_payment', 'payment_claimed', 'queued', 'printing', 'ready', 'completed'];
  const at = order_.indexOf(order.status);
  const reached = [
    order.paymentStatus === 'paid' || order.paymentMode === 'pay_at_pickup' ? at >= 0 : false,
    at >= 2,
    at >= 3,
    at >= 4,
  ];
  const labels: readonly string[] = order.paymentMode === 'pay_at_pickup' ? [t.status.pickupFirstStep, ...t.status.steps.slice(1)] : t.status.steps;
  const ready = order.status === 'ready' || order.status === 'completed';
  return (
    <ol className="mt-5 grid grid-cols-4 gap-1.5" aria-label={t.status.progress}>
      {labels.map((l, i) => (
        <li key={l} className="min-w-0">
          <div className={`h-1 rounded-full ${reached[i] ? (ready ? 'bg-magenta-ink' : 'bg-toner') : 'bg-hairline'}`} />
          <p className={`mt-1.5 truncate text-small ${reached[i] ? 'font-semibold text-toner' : 'text-graphite'}`}>
            {l}
            <span className="sr-only">{reached[i] ? ` (${t.status.done})` : ''}</span>
          </p>
        </li>
      ))}
    </ol>
  );
}
