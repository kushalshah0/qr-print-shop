'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_ORIGIN, api, ApiError } from './api';
import type { OrderView } from './types';

/**
 * The order, kept live over Server-Sent Events. EventSource reconnects by itself and the
 * server resends the full order on connect, so a closed-and-reopened page catches up.
 */
export function useOrder(orderId: string) {
  const [order, setOrder] = useState<OrderView | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);

  useEffect(() => {
    let cancelled = false;
    api<OrderView>(`/orders/${orderId}`)
      .then((o) => !cancelled && setOrder(o))
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setGone(true);
        else setError(e.message);
      });

    const es = new EventSource(`${API_ORIGIN}/api/orders/${orderId}/events`);
    es.addEventListener('order', (e) => {
      setOrder(JSON.parse((e as MessageEvent).data));
      setLive(true);
      setError(null);
    });
    es.addEventListener('gone', () => {
      setGone(true);
      es.close();
    });
    es.onerror = () => setLive(es.readyState === EventSource.OPEN);
    es.onopen = () => setLive(true);
    return () => {
      cancelled = true;
      es.close();
    };
  }, [orderId]);

  /** Apply a response from a POST/PATCH right away instead of waiting for the SSE echo. */
  const apply = useCallback((o: OrderView) => setOrder(o), []);
  return { order, apply, gone, error, live };
}
