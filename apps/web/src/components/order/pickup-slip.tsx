'use client';

import { useEffect, useState } from 'react';
import { t } from '@/i18n';

export type SlipTone = 'waiting' | 'ready' | 'closed';

const band: Record<SlipTone, string> = {
  waiting: 'bg-yellow-ink',
  ready: 'bg-magenta-ink',
  closed: 'bg-graphite',
};

/**
 * The one memorable thing: the pickup code as a printed slip with a perforated top edge.
 * It slides up once, like paper leaving a printer, the first time this order shows it,
 * and its ink band turns from yellow to magenta when the prints are ready.
 */
export function PickupSlip({
  orderId,
  code,
  tone,
  label,
  badge,
  children,
}: {
  orderId: string;
  code: string;
  tone: SlipTone;
  label: string;
  badge?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const [emerge, setEmerge] = useState(false);

  useEffect(() => {
    const key = `qrprint:slip:${orderId}`;
    try {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, '1');
        setEmerge(true);
      }
    } catch {}
  }, [orderId]);

  return (
    // The printer's paper slot: the slip rises out of this edge.
    <div className="overflow-hidden border-b-2 border-toner pt-2">
      <section aria-label={t.status.yourCode} className={`slip px-5 pb-6 pt-7 ${emerge ? 'slip-emerge' : ''}`}>
        <div className="flex min-h-7 items-center justify-between gap-3">
          <div aria-hidden className={`slip-band h-1.5 w-12 rounded-full ${band[tone]}`} />
          {badge}
        </div>
        <p className="mt-3 text-small font-semibold text-graphite">{t.status.yourCode}</p>
        <p className={`slip-code mt-1 ${tone === 'closed' ? 'text-graphite' : 'text-magenta-ink'}`}>{code}</p>
        <div className="slip-tear my-5" />
        <p className="font-display text-lead font-semibold" aria-live="polite">
          {label}
        </p>
        {children}
      </section>
    </div>
  );
}
