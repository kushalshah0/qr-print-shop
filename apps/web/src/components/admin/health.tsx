'use client';

import { useEffect } from 'react';
import { Button, ErrorNote } from '../ui';
import { Card, Loading, useAdminData } from './common';
import { AdminShell, ago, fmtDate } from './shell';

interface Health {
  checkedAt: string;
  api: { uptimeSeconds: number; version: string; node: string; memoryMb: number; environment: string };
  database: { ok: boolean; latencyMs: number };
  worker: { alive: boolean; lastExpiryRun: string | null; lastCleanupRun: string | null };
  queues: { name: string; waiting: number; active: number; failed24h: number; completed24h: number; lastCompletedAt: string | null }[];
  connections: { customerStreams: number; dashboards: number; pcs: number };
  storage: { filesStored: number; bytesStored: number };
  features: { webPush: boolean; errorReports: boolean; devRoutes: boolean };
}

const QUEUE_LABEL: Record<string, string> = {
  'process-file': 'Check uploads and count pages',
  'expire-orders': 'Expire unpaid orders (every minute)',
  'cleanup-files': 'Delete files older than a day (nightly)',
};

const uptime = (s: number) => (s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`);
const size = (b: number) => (b < 1_048_576 ? `${Math.round(b / 1024)} KB` : b < 1_073_741_824 ? `${(b / 1_048_576).toFixed(1)} MB` : `${(b / 1_073_741_824).toFixed(2)} GB`);

export function AdminHealth() {
  return <AdminShell title="System health">{() => <HealthBody />}</AdminShell>;
}

function HealthBody() {
  const { data, error, reload } = useAdminData<Health>('/health');
  useEffect(() => {
    const timer = setInterval(reload, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data) return <Loading />;
  const failed = data.queues.reduce((n, q) => n + q.failed24h, 0);
  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3 text-small text-graphite">
        Checked {fmtDate(data.checkedAt, true)}, refreshes every 30 seconds.
        <Button variant="outline" className="ml-auto" onClick={reload}>
          Check now
        </Button>
      </div>
      <section aria-label="Services" className="grid gap-3 md:grid-cols-3">
        <Check ok label="API" detail={`Up ${uptime(data.api.uptimeSeconds)} · ${data.api.memoryMb} MB memory`} />
        {/* A managed database far away answers in a few hundred ms; only well over a second is worth a look. */}
        <Check ok={data.database.ok} slow={data.database.latencyMs > 1000} label="Database" detail={`Answered in ${data.database.latencyMs} ms`} />
        <Check
          ok={data.worker.alive}
          label="Background worker"
          detail={data.worker.alive ? `Last run ${ago(data.worker.lastExpiryRun)}` : data.worker.lastExpiryRun ? `Stopped: last run ${ago(data.worker.lastExpiryRun)}` : 'Has not run yet'}
        />
      </section>

      <Card title="Background jobs, last 24 hours" id="queues">
        {failed > 0 && <p className="mb-2 text-small font-semibold text-magenta-ink">{failed} jobs failed in the last 24 hours. The worker log has the errors.</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-small">
            <thead className="text-graphite">
              <tr className="border-b border-hairline">
                <th className="py-2 pr-4 font-semibold">Job</th>
                <th className="py-2 pr-4 text-right font-semibold">Waiting</th>
                <th className="py-2 pr-4 text-right font-semibold">Running</th>
                <th className="py-2 pr-4 text-right font-semibold">Done</th>
                <th className="py-2 pr-4 text-right font-semibold">Failed</th>
                <th className="py-2 font-semibold">Last finished</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {data.queues.map((q) => (
                <tr key={q.name}>
                  <td className="py-2 pr-4">{QUEUE_LABEL[q.name] ?? q.name}</td>
                  <td className="figures py-2 pr-4 text-right">{q.waiting}</td>
                  <td className="figures py-2 pr-4 text-right">{q.active}</td>
                  <td className="figures py-2 pr-4 text-right">{q.completed24h}</td>
                  <td className={`figures py-2 pr-4 text-right ${q.failed24h > 0 ? 'font-semibold text-magenta-ink' : ''}`}>{q.failed24h}</td>
                  <td className="py-2 text-graphite">{ago(q.lastCompletedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-5 md:grid-cols-3">
        <Card title="Live connections" id="connections">
          <Rows rows={[['Customers watching an order', data.connections.customerStreams], ['Shop dashboards open', data.connections.dashboards], ['Shop PCs connected', data.connections.pcs]]} />
        </Card>
        <Card title="Stored files" id="storage">
          <Rows rows={[['Files kept', data.storage.filesStored], ['Space used', size(data.storage.bytesStored)], ['Last clean-up', ago(data.worker.lastCleanupRun)]]} />
        </Card>
        <Card title="Server" id="server">
          <Rows
            rows={[
              ['Environment', data.api.environment],
              ['Version', data.api.version],
              ['Node', data.api.node],
              ['Push notifications', data.features.webPush ? 'On' : 'Off'],
              ['Error reports', data.features.errorReports ? 'On' : 'Off'],
              ...(data.features.devRoutes ? ([['Test routes', 'On: turn off in production']] as [string, string][]) : []),
            ]}
          />
        </Card>
      </div>
    </div>
  );
}

function Check({ ok, slow, label, detail }: { ok: boolean; slow?: boolean; label: string; detail: string }) {
  const dot = !ok ? 'bg-magenta-ink' : slow ? 'bg-yellow-ink' : 'bg-cyan-ink';
  return (
    <div className={`rounded-sheet border bg-sheet p-4 ${ok ? 'border-hairline' : 'border-2 border-magenta-ink'}`}>
      <p className="flex items-center gap-2 font-semibold">
        <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${dot}`} />
        {label}
        <span className={`ml-auto text-small ${ok ? 'text-graphite' : 'text-magenta-ink'}`}>{!ok ? 'Problem' : slow ? 'Slow' : 'Working'}</span>
      </p>
      <p className="mt-1 text-small text-graphite">{detail}</p>
    </div>
  );
}

function Rows({ rows }: { rows: [string, string | number][] }) {
  return (
    <dl className="grid gap-1 text-small">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3">
          <dt className="text-graphite">{k}</dt>
          <dd className="figures text-right">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
