'use client';

import { useEffect, useState } from 'react';
import { t } from '@/i18n';
import { api } from '@/lib/api';

type State = 'hidden' | 'idle' | 'asking' | 'on' | 'denied' | 'failed';
const remembered = (orderId: string) => `qrprint:alert:${orderId}`;

/**
 * "Tell me when it's ready": one web push alert for this order. Hidden where the browser
 * can't do push (e.g. iPhone Safari outside an installed app) or the site has no keys.
 */
export function ReadyAlert({ orderId }: { orderId: string }) {
  const [state, setState] = useState<State>('hidden');
  const [publicKey, setPublicKey] = useState<string | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    if (localStorage.getItem(remembered(orderId))) return setState('on');
    if (Notification.permission === 'denied') return setState('denied');
    api<{ publicKey: string | null }>('/push/key')
      .then(({ publicKey: k }) => {
        if (!k) return;
        setPublicKey(k);
        setState('idle');
      })
      .catch(() => undefined);
  }, [orderId]);

  async function turnOn() {
    if (!publicKey) return;
    setState('asking');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return setState(permission === 'denied' ? 'denied' : 'idle');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey /* base64url, as the spec allows */ }));
      await api(`/orders/${orderId}/push`, { method: 'POST', json: sub.toJSON() });
      localStorage.setItem(remembered(orderId), '1');
      setState('on');
    } catch {
      setState('failed');
    }
  }

  if (state === 'hidden') return null;
  if (state === 'idle' || state === 'asking')
    return (
      <button
        onClick={() => void turnOn()}
        disabled={state === 'asking'}
        className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-sheet border border-hairline bg-sheet px-4 font-semibold text-toner hover:border-graphite disabled:opacity-60"
      >
        <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4 text-cyan-ink" fill="currentColor">
          <path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.6L2.2 11h11.6l-1.3-2.4V6A4.5 4.5 0 0 0 8 1.5ZM6.2 12.5a1.8 1.8 0 0 0 3.6 0H6.2Z" />
        </svg>
        {state === 'asking' ? t.status.alert.asking : t.status.alert.ask}
      </button>
    );
  return (
    <p role="status" className={`mt-5 text-small ${state === 'on' ? 'font-semibold text-cyan-ink' : 'text-graphite'}`}>
      {t.status.alert[state]}
    </p>
  );
}
