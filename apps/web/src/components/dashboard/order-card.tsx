'use client';

import { formatRupees } from '@qrprint/shared/price';
import { useState } from 'react';
import { t } from '@/i18n';
import { isAgentOnline } from '@qrprint/shared/agent';
import type { AgentView, QueueItem } from '@/lib/types';
import { Spinner } from '../ui';

const minutesSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);

/** One order on the board. Metadata only: never the document contents. */
export function OrderCard({
  order: o,
  act,
  fileAct,
  agents = [],
  simulate,
}: {
  order: QueueItem;
  act: (id: string, path: string) => Promise<void>;
  fileAct: (fileId: string, path: 'reprint' | 'fail', body?: { agentId: string; printer: string }) => Promise<void>;
  agents?: AgentView[];
  simulate?: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  async function run(path: string, fn: () => Promise<void>) {
    setBusy(path);
    await fn();
    setBusy(null);
  }
  const action = (path: string, label: string, kind: 'primary' | 'outline' = 'primary') => (
    <button
      key={path}
      disabled={!!busy}
      onClick={() => run(path, () => act(o.id, path))}
      className={`inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-sheet px-3 text-small font-semibold disabled:opacity-50 ${
        kind === 'primary' ? 'bg-cyan-ink text-white hover:bg-cyan-deep' : 'border border-hairline bg-sheet text-toner hover:border-graphite'
      }`}
    >
      {busy === path && <Spinner className="h-3 w-3" />}
      {label}
    </button>
  );

  const fileButton = (key: string, label: string, kind: 'primary' | 'outline', fileIds: string[]) => (
    <button
      key={key}
      disabled={!!busy || fileIds.length === 0}
      onClick={() => run(key, async () => { for (const id of fileIds) await fileAct(id, 'reprint'); })}
      className={`inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-sheet px-3 text-small font-semibold disabled:opacity-50 ${
        kind === 'primary' ? 'bg-cyan-ink text-white hover:bg-cyan-deep' : 'border border-hairline bg-sheet text-toner hover:border-graphite'
      }`}
    >
      {busy === key && <Spinner className="h-3 w-3" />}
      {label}
    </button>
  );
  const confirmButton = (key: string, label: string, question: string, fn: () => Promise<void>) => (
    <button
      key={key}
      disabled={!!busy}
      onClick={() => window.confirm(question) && run(key, fn)}
      className="inline-flex min-h-11 flex-auto items-center justify-center gap-2 whitespace-nowrap rounded-sheet border border-hairline bg-sheet px-3 text-small font-semibold text-toner hover:border-graphite disabled:opacity-50"
    >
      {busy === key && <Spinner className="h-3 w-3" />}
      {label}
    </button>
  );

  /**
   * "Reprint on…": any printer of an online PC, including one whose role doesn't normally take
   * this job (the shop's call). Files whose server copy is gone can only go back to their PC.
   */
  const reprintOn = (files: QueueItem['files'], kind: 'primary' | 'outline' = 'outline') => {
    const pinned = new Set(files.filter((f) => f.onlyOnPc && f.agentId).map((f) => f.agentId));
    const pcs = agents.filter((a) => isAgentOnline(a.lastSeenAt) && a.printers.length && (pinned.size === 0 || (pinned.size === 1 && pinned.has(a.id))));
    if (!files.length || !pcs.length) return null;
    const manyPcs = agents.filter((a) => isAgentOnline(a.lastSeenAt)).length > 1;
    return (
      <select
        key="reprint-on"
        aria-label={t.dashboard.reprintOnLabel(o.pickupCode)}
        disabled={!!busy}
        value=""
        onChange={(e) => {
          const [agentId, printer] = JSON.parse(e.target.value) as [string, string];
          void run('reprint-on', async () => {
            for (const f of files) await fileAct(f.id, 'reprint', { agentId, printer });
          });
        }}
        className={`min-h-11 flex-auto cursor-pointer rounded-sheet px-3 text-small font-semibold disabled:opacity-50 ${
          kind === 'primary' ? 'bg-cyan-ink text-white' : 'border border-hairline bg-sheet text-toner hover:border-graphite'
        }`}
      >
        <option value="" disabled>
          {t.dashboard.reprintOn}
        </option>
        {pcs.flatMap((a) =>
          a.printers.map((p) => (
            <option key={`${a.id}:${p.name}`} value={JSON.stringify([a.id, p.name])}>
              {manyPcs ? `${p.name} · ${a.deviceName}` : p.name}
            </option>
          )),
        )}
      </select>
    );
  };

  const fileLabel = (f: QueueItem['files'][number]) => {
    if (f.status === 'failed') return `${t.dashboard.fileStatus.failed}${f.error ? `: ${f.error}` : ''}`;
    if (f.status === 'processed') return f.printer ? t.dashboard.fileOn.sent(f.printer) : t.dashboard.fileOn.waiting;
    if (f.printer && (f.status === 'sent' || f.status === 'printing' || f.status === 'done')) return t.dashboard.fileOn[f.status](f.printer);
    return t.dashboard.fileStatus[f.status] ?? f.status;
  };

  const claimed = o.status === 'payment_claimed';
  const accent =
    o.column === 'check_payment' ? (claimed || o.paymentMethod === 'counter' ? 'bg-yellow-ink' : 'bg-hairline') : o.column === 'ready' || o.column === 'to_collect' ? 'bg-magenta-ink' : o.status === 'failed' ? 'bg-magenta-ink' : 'bg-toner';
  const since = minutesSince(o.claimedAt ?? o.releasedAt ?? o.createdAt);

  let headline: string | null = null;
  if (o.column === 'check_payment') {
    headline = claimed ? t.dashboard.says(o.pickupCode, o.totalPaisa) : o.paymentMethod === 'counter' ? t.dashboard.atCounter(o.totalPaisa) : t.dashboard.waitingQr;
  }

  const statusText =
    o.status === 'queued' ? t.dashboard.queued : o.status === 'printing' ? t.dashboard.printingNow : o.status === 'failed' ? t.dashboard.failed : null;

  return (
    <li className="relative overflow-hidden rounded-sheet border border-hairline bg-sheet">
      <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${accent}`} />
      <div className="py-3 pl-5 pr-4">
        <div className="flex items-baseline justify-between gap-3">
          <p className="figures text-title font-bold text-magenta-ink">{o.pickupCode}</p>
          <p className="figures text-lead font-semibold">{formatRupees(o.totalPaisa)}</p>
        </div>
        <p className="mt-0.5 flex flex-wrap gap-x-2 text-small text-graphite">
          <span>{o.paymentMode === 'pay_at_pickup' ? t.dashboard.payAtPickup : o.paymentStatus === 'paid' ? t.dashboard.paid : o.paymentMethod === 'counter' ? t.pay.counter : t.pay.qr}</span>
          <span aria-hidden>·</span>
          <span>{t.dashboard.since(since)}</span>
          {statusText && (
            <>
              <span aria-hidden>·</span>
              <span className={o.status === 'failed' ? 'font-semibold text-magenta-ink' : 'font-semibold text-toner'}>{statusText}</span>
            </>
          )}
        </p>

        {headline && <p className="mt-2 font-semibold">{headline}</p>}
        {claimed && <p className="text-small text-graphite">{t.dashboard.checkWallet}</p>}

        <ul className="mt-2 grid gap-1 border-t border-hairline pt-2 text-small">
          {o.files.map((f) => (
            <li key={f.id}>
              <div className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{f.name}</span>
                <span className="flex-none text-graphite">
                  {f.layout === 'id_card'
                    ? t.dashboard.idCardFileLine(f.doc, f.copies, f.colorMode === 'color' ? t.shop.colour : t.shop.bw)
                    : f.layout === 'passport' || f.layout === 'n_up'
                    ? t.dashboard.layoutFileLine(f.layout, f.perPage ?? 0, f.copies, f.colorMode === 'color' ? t.shop.colour : t.shop.bw)
                    : t.dashboard.fileLine(
                        f.pages,
                        f.copies,
                        f.mixed && !f.split ? t.dashboard.mixed : f.colorMode === 'color' ? t.shop.colour : t.shop.bw,
                        f.sides === 'double' ? t.shop.bothSides : t.shop.oneSide,
                      )}
                  {f.paperSize !== 'A4' && <strong className="text-toner">{t.dashboard.paperNote(f.paperSize)}</strong>}
                </span>
              </div>
              {o.column === 'printing' && (
                <p className={`text-small ${f.status === 'failed' ? 'font-semibold text-magenta-ink' : 'text-graphite'}`}>{fileLabel(f)}</p>
              )}
            </li>
          ))}
        </ul>
        {o.files.some((f) => f.mixed) && <p className="mt-1 text-small font-semibold text-toner">{t.dashboard.mixedNote}</p>}

        <div className="mt-3 flex flex-wrap gap-2">
          {o.column === 'check_payment' && (
            <>
              {action('confirm-payment', t.dashboard.confirm)}
              {claimed && action('reject-payment', t.dashboard.notReceived, 'outline')}
            </>
          )}
          {o.column === 'ready' && action('hand-over', t.dashboard.done)}
          {o.status === 'failed' && (
            <>
              {fileButton('reprint', t.dashboard.reprint, 'primary', o.files.filter((f) => f.status === 'failed').map((f) => f.id))}
              {reprintOn(o.files.filter((f) => f.status === 'failed'))}
              {confirmButton('close', t.dashboard.refundClose, t.dashboard.refundCloseConfirm(o.pickupCode, o.totalPaisa), () => act(o.id, 'close'))}
            </>
          )}
          {(o.status === 'queued' || o.status === 'printing') &&
            confirmButton('fail', t.dashboard.markFailed, t.dashboard.markFailedConfirm(o.pickupCode), async () => {
              for (const f of o.files.filter((f) => f.status !== 'done' && f.status !== 'failed')) await fileAct(f.id, 'fail');
            })}
          {(o.column === 'ready' || o.column === 'to_collect') && fileButton('reprint', t.dashboard.reprint, 'outline', o.files.map((f) => f.id))}
          {(o.column === 'ready' || o.column === 'to_collect') && reprintOn(o.files)}
          {o.column === 'to_collect' && (
            <>
              {action('mark-paid', t.dashboard.markPaid)}
              <button
                disabled={!!busy}
                onClick={() => window.confirm(t.dashboard.writeOffConfirm(o.pickupCode, o.totalPaisa)) && run('write-off', () => act(o.id, 'write-off'))}
                className="inline-flex min-h-11 flex-auto items-center justify-center whitespace-nowrap rounded-sheet border border-hairline bg-sheet px-3 text-small font-semibold text-toner hover:border-graphite disabled:opacity-50"
              >
                {t.dashboard.writeOff}
              </button>
            </>
          )}
          {o.column === 'printing' && o.status === 'queued' && simulate && (
            <button
              disabled={!!busy}
              onClick={() => run('simulate', () => simulate(o.id))}
              className="inline-flex min-h-11 items-center justify-center rounded-sheet border border-dashed border-graphite px-3 text-small text-graphite"
            >
              {t.dashboard.simulate}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
