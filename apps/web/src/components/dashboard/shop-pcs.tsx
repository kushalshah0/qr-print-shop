'use client';

import { isAgentOnline } from '@qrprint/shared/agent';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import type { AgentView, PrinterRole } from '@/lib/types';
import { Button, ErrorNote, Spinner } from '../ui';

const minsSince = (iso: string | null) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 60_000) : 0);

/** Sidebar button showing whether the shop PC is printing, and the "Shop PCs" dialog behind it. */
export function ShopPcs({ token, agents, onChange }: { token: string; agents: AgentView[]; onChange: (a: AgentView[]) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justPaired, setJustPaired] = useState<string | null>(null);
  const [, tick] = useState(0);
  const known = useRef(new Set(agents.map((a) => a.id)));

  // Countdown while a code is shown; also keeps "online" honest between heartbeats.
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), code ? 1000 : 15_000);
    return () => clearInterval(i);
  }, [code]);

  // A new PC appeared while the code was on screen: it paired.
  useEffect(() => {
    const fresh = agents.find((a) => !known.current.has(a.id));
    agents.forEach((a) => known.current.add(a.id));
    if (fresh && code) {
      setJustPaired(fresh.deviceName);
      setCode(null);
    }
  }, [agents, code]);

  const online = agents.filter((a) => isAgentOnline(a.lastSeenAt));
  // Online printers by what they take; a missing kind means those orders wait.
  const onlineRoles = online.flatMap((a) => a.printers.map((p) => a.roles[p.name] ?? 'off'));
  const missing = [
    !onlineRoles.some((r) => r === 'bw' || r === 'both') && t.dashboard.pcs.kindBw,
    !onlineRoles.some((r) => r === 'color' || r === 'both') && t.dashboard.pcs.kindColour,
  ].filter(Boolean);
  const gaps = online.length && online.some((a) => a.printers.length) && missing.length ? missing.join(' or ') : null;
  const latestSeen = agents.map((a) => a.lastSeenAt).filter(Boolean).sort().at(-1) ?? null;

  async function newCode() {
    setBusy(true);
    setError(null);
    setJustPaired(null);
    try {
      setCode(await api('/shop/agents/pair', { method: 'POST', token }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  async function setRole(a: AgentView, printer: string, role: PrinterRole) {
    setBusy(true);
    setError(null);
    try {
      onChange(await api<AgentView[]>(`/shop/agents/${a.id}/printers`, { method: 'PATCH', token, json: { roles: { [printer]: role } } }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  async function remove(a: AgentView) {
    if (!window.confirm(t.dashboard.pcs.removeConfirm(a.deviceName))) return;
    try {
      onChange(await api<AgentView[]>(`/shop/agents/${a.id}`, { method: 'DELETE', token }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
    }
  }

  const secondsLeft = code ? Math.max(0, Math.round((new Date(code.expiresAt).getTime() - Date.now()) / 1000)) : 0;

  let chip: React.ReactNode;
  if (agents.length === 0) {
    chip = (
      <>
        <span aria-hidden className="h-2 w-2 rounded-full bg-graphite" />
        {t.dashboard.pcs.add}
      </>
    );
  } else if (online.length > 0 && !gaps) {
    chip = (
      <>
        <span aria-hidden className="h-2 w-2 rounded-full bg-cyan-ink" />
        <span className="text-cyan-ink">{t.dashboard.pcs.online}</span>
      </>
    );
  } else {
    // Offline, or online with no printer for B/W or colour: the shopkeeper must act. Magenta, icon and words.
    chip = (
      <span className="flex items-center gap-1.5 text-magenta-ink">
        <svg aria-hidden viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor">
          <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3.5h1.5v5h-1.5v-5Zm0 6.25h1.5v1.5h-1.5v-1.5Z" />
        </svg>
        {online.length > 0 ? t.dashboard.pcs.checkPrinters : t.dashboard.pcs.offline(minsSince(latestSeen))}
      </span>
    );
  }

  return (
    <>
      <button
        className="flex min-h-11 w-full items-center gap-2 rounded-sheet px-3 text-left font-semibold hover:bg-paper"
        onClick={() => {
          setError(null);
          setJustPaired(null);
          dialog.current?.showModal();
          if (agents.length === 0 && !code) void newCode();
        }}
      >
        {chip}
      </button>

      <dialog
        ref={dialog}
        aria-labelledby="pcs-title"
        className="m-auto w-[min(92vw,440px)] rounded-sheet border border-hairline bg-sheet p-0 text-toner backdrop:bg-toner/40"
        onClose={() => setCode(null)}
      >
        <div className="p-5">
          <div className="flex items-center justify-between">
            <h2 id="pcs-title" className="font-display text-lead font-semibold">
              {t.dashboard.pcs.title}
            </h2>
            <button className="min-h-11 px-2 text-small text-graphite underline-offset-4 hover:underline" onClick={() => dialog.current?.close()}>
              {t.dashboard.pcs.close}
            </button>
          </div>

          {agents.length === 0 && !code && <p className="mt-2 text-small text-graphite">{t.dashboard.pcs.noneNote}</p>}
          {gaps && <ErrorNote className="mt-3">{t.dashboard.pcs.noPrinterFor(gaps)}</ErrorNote>}

          {agents.length > 0 && (
            <ul className="mt-3 divide-y divide-hairline border-y border-hairline">
              {agents.map((a) => {
                const on = isAgentOnline(a.lastSeenAt);
                return (
                  <li key={a.id} className="py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold">{a.deviceName}</p>
                        <p className={`text-small ${on ? 'text-cyan-ink' : 'text-magenta-ink'}`}>
                          {!a.lastSeenAt ? (
                            <span className="text-graphite">{t.dashboard.pcs.waiting}</span>
                          ) : (
                            <>
                              {on ? t.dashboard.pcs.online : t.dashboard.pcs.offline(0)}
                              <span className="text-graphite"> · {t.dashboard.pcs.lastSeen(minsSince(a.lastSeenAt))}</span>
                            </>
                          )}
                        </p>
                      </div>
                      <button className="min-h-11 text-small text-graphite underline-offset-4 hover:underline" onClick={() => remove(a)}>
                        {t.dashboard.pcs.remove}
                      </button>
                    </div>
                    {a.printers.length > 0 && (
                      <ul className="mt-2 grid gap-1.5">
                        {a.printers.map((p) => (
                          <li key={p.name} className="flex items-center justify-between gap-3 text-small">
                            <span className="min-w-0 truncate">{p.name}</span>
                            <select
                              aria-label={t.dashboard.pcs.roleLabel(p.name)}
                              value={a.roles[p.name] ?? 'off'}
                              disabled={busy}
                              onChange={(e) => void setRole(a, p.name, e.target.value as PrinterRole)}
                              className={`min-h-11 flex-none rounded-sheet border border-hairline bg-sheet px-2 text-small ${
                                (a.roles[p.name] ?? 'off') === 'off' ? 'text-graphite' : 'font-semibold text-toner'
                              }`}
                            >
                              {(['bw', 'color', 'both', 'off'] as const).map((r) => (
                                <option key={r} value={r} disabled={r !== 'bw' && r !== 'off' && p.supportsColor === false}>
                                  {t.dashboard.pcs.roles[r]}
                                </option>
                              ))}
                            </select>
                          </li>
                        ))}
                        <li className="text-small text-graphite">{a.settings.autoPrint === false ? t.dashboard.pcs.approve : t.dashboard.pcs.autoPrint}</li>
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {justPaired && <p className="mt-4 font-semibold text-cyan-ink" role="status">{t.dashboard.pcs.paired(justPaired)}</p>}

          {code ? (
            <div className="mt-4">
              <p className="text-small font-semibold text-graphite">{t.dashboard.pcs.codeTitle}</p>
              {secondsLeft > 0 ? (
                <>
                  <p className="figures mt-1 text-code font-bold tracking-[0.12em]" aria-live="polite">
                    {code.code.slice(0, 3)} {code.code.slice(3)}
                  </p>
                  <ol className="mt-3 grid gap-1 text-small">
                    {t.dashboard.pcs.codeSteps.map((s, i) => (
                      <li key={s}>
                        {i + 1}. {s}
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-small text-graphite">{t.dashboard.pcs.validFor(Math.ceil(secondsLeft / 60))}</p>
                </>
              ) : (
                <p className="mt-1 text-small text-graphite">{t.dashboard.pcs.expired}</p>
              )}
            </div>
          ) : null}

          {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
          <div className="mt-5 flex justify-end">
            <Button variant={code && secondsLeft > 0 ? 'outline' : 'primary'} busy={busy} onClick={newCode}>
              {busy && <Spinner />}
              {code ? t.dashboard.pcs.newCode : t.dashboard.pcs.add}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
