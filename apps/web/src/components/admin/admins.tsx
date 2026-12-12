'use client';

import { useState, type FormEvent } from 'react';
import { adminApi, type AdminSession } from '@/lib/admin-session';
import { Button, ErrorNote } from '../ui';
import { Card, field, labelCls, Loading, TempPassword, useAction, useAdminData } from './common';
import { AdminShell, ago } from './shell';

interface AdminRow {
  id: string;
  email: string;
  name: string;
  disabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export function AdminAdmins() {
  return <AdminShell title="Admins">{(s) => <AdminsBody session={s} />}</AdminShell>;
}

function AdminsBody({ session }: { session: AdminSession }) {
  const { data, error, reload } = useAdminData<AdminRow[]>('/admins');
  const { busy, run, ErrorBox } = useAction();
  const [temp, setTemp] = useState<{ who: string; password: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '' });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const res = await run('add', () => adminApi<{ admin: AdminRow; temporaryPassword: string }>('/admins', { method: 'POST', json: form }));
    if (res) {
      setTemp({ who: res.admin.email, password: res.temporaryPassword });
      setAdding(false);
      setForm({ name: '', email: '' });
      await reload();
    }
  };

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Loading />;
  return (
    <Card
      title="People who can run this admin"
      id="admins"
      actions={
        !adding && (
          <Button variant="outline" onClick={() => setAdding(true)}>
            Add admin
          </Button>
        )
      }
    >
      <p className="mb-3 text-small text-graphite">Admins can approve and suspend shops, change plans and reset any login. Add only people who need that.</p>
      {temp && <TempPassword who={temp.who} password={temp.password} onDone={() => setTemp(null)} />}
      {adding && (
        <form onSubmit={add} className="mb-4 grid gap-3 rounded-sheet border border-hairline p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <label className="grid gap-1">
            <span className={labelCls}>Name</span>
            <input required minLength={2} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} />
          </label>
          <label className="grid gap-1">
            <span className={labelCls}>Email</span>
            <input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={field} />
          </label>
          <div className="flex gap-2">
            <Button type="submit" busy={busy === 'add'}>
              Create
            </Button>
            <Button type="button" variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ul className="divide-y divide-hairline">
        {data.map((a) => {
          const me = a.id === session.admin.id;
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <div className="min-w-56">
                <p className={`font-semibold ${a.disabled ? 'text-graphite line-through' : ''}`}>
                  {a.name || a.email}
                  {me && <span className="font-normal text-graphite"> (you)</span>}
                </p>
                <p className="text-small text-graphite">{a.email}</p>
              </div>
              <div className="flex flex-wrap gap-x-3 text-small">
                {a.disabled && <span className="font-semibold text-magenta-ink">Turned off</span>}
                {a.mustChangePassword && <span className="text-graphite">Must choose a password</span>}
                <span className="text-graphite">{a.lastLoginAt ? `Last login ${ago(a.lastLoginAt)}` : 'Never logged in'}</span>
              </div>
              {!me && (
                <div className="ml-auto flex gap-1 text-small">
                  <button
                    className="min-h-9 rounded-sheet border border-hairline px-3 hover:border-cyan-ink disabled:opacity-50"
                    disabled={!!busy}
                    onClick={async () => {
                      const res = await run(`reset:${a.id}`, () => adminApi<{ temporaryPassword: string }>(`/admins/${a.id}/reset-password`, { method: 'POST' }), `Give ${a.email} a new temporary password? They are signed out.`);
                      if (res) {
                        setTemp({ who: a.email, password: res.temporaryPassword });
                        await reload();
                      }
                    }}
                  >
                    {busy === `reset:${a.id}` ? '…' : 'Reset password'}
                  </button>
                  <button
                    className={`min-h-9 rounded-sheet border border-hairline px-3 disabled:opacity-50 ${a.disabled ? 'hover:border-cyan-ink' : 'text-magenta-ink hover:border-magenta-ink'}`}
                    disabled={!!busy}
                    onClick={async () => {
                      const ok = await run(`toggle:${a.id}`, () => adminApi(`/admins/${a.id}`, { method: 'PATCH', json: { disabled: !a.disabled } }).then(() => true), a.disabled ? undefined : `Turn off ${a.email}? They are signed out at once.`);
                      if (ok) await reload();
                    }}
                  >
                    {busy === `toggle:${a.id}` ? '…' : a.disabled ? 'Turn on' : 'Turn off'}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorBox />
    </Card>
  );
}
