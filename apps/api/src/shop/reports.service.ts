import { Injectable } from '@nestjs/common';
import { Prisma } from '@qrprint/db';
import type { ReportQuery } from '@qrprint/shared';
import { PrismaService } from '../infra/prisma.service';

const NPT_OFFSET_MS = (5 * 60 + 45) * 60_000;
/** Midnight in Kathmandu of a YYYY-MM-DD date, as a UTC instant. */
const kathmanduMidnight = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - NPT_OFFSET_MS);

export interface ReportRow {
  period: string; // YYYY-MM-DD or YYYY-MM
  orders: number;
  pages: number; // printed page sides: pages in range × copies
  paidPaisa: number;
  writtenOffPaisa: number;
  duePaisa: number; // pay at pickup, not yet paid or written off
  refundedOrders: number;
  refundedPaisa: number;
}

/**
 * Orders released to the printer, grouped by the Kathmandu day or month they were released.
 * Orders the shop refunded and closed count only as refunds, not as orders, pages or income.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async report(shopId: string, q: ReportQuery): Promise<{ rows: ReportRow[]; total: Omit<ReportRow, 'period'> }> {
    const from = kathmanduMidnight(q.from);
    const to = new Date(kathmanduMidnight(q.to).getTime() + 86_400_000);
    const unit = q.group === 'month' ? 'month' : 'day';
    const fmt = q.group === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
    const raw = await this.prisma.db.$queryRaw<
      { period: string; orders: bigint; pages: bigint | null; paid: bigint | null; written_off: bigint | null; due: bigint | null; refunded_orders: bigint; refunded: bigint | null }[]
    >(Prisma.sql`
      WITH o AS (
        SELECT o.total_paisa, o.payment_status,
               (o.released_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kathmandu' AS local_at,
               EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.event = 'close_failed') AS refunded,
               COALESCE((SELECT SUM(f.billable_pages * f.copies) FROM order_files f
                         WHERE f.order_id = o.id AND f.status NOT IN ('rejected', 'uploading')), 0) AS pages
        FROM orders o
        WHERE o.shop_id = ${shopId}::uuid AND o.released_at >= ${from} AND o.released_at < ${to}
      )
      SELECT to_char(date_trunc(${unit}, local_at), ${fmt}) AS period,
             COUNT(*) FILTER (WHERE NOT refunded) AS orders,
             SUM(pages) FILTER (WHERE NOT refunded) AS pages,
             SUM(total_paisa) FILTER (WHERE NOT refunded AND payment_status = 'paid') AS paid,
             SUM(total_paisa) FILTER (WHERE NOT refunded AND payment_status = 'written_off') AS written_off,
             SUM(total_paisa) FILTER (WHERE NOT refunded AND payment_status IN ('unpaid', 'claimed')) AS due,
             COUNT(*) FILTER (WHERE refunded) AS refunded_orders,
             SUM(total_paisa) FILTER (WHERE refunded AND payment_status = 'paid') AS refunded
      FROM o GROUP BY 1 ORDER BY 1`);

    const byPeriod = new Map(
      raw.map((r) => [
        r.period,
        {
          period: r.period,
          orders: Number(r.orders),
          pages: Number(r.pages ?? 0),
          paidPaisa: Number(r.paid ?? 0),
          writtenOffPaisa: Number(r.written_off ?? 0),
          duePaisa: Number(r.due ?? 0),
          refundedOrders: Number(r.refunded_orders),
          refundedPaisa: Number(r.refunded ?? 0),
        },
      ]),
    );
    // Every day or month in the range, newest first, quiet ones as zeros.
    const rows: ReportRow[] = [];
    for (const period of periods(q)) {
      rows.push(byPeriod.get(period) ?? { period, orders: 0, pages: 0, paidPaisa: 0, writtenOffPaisa: 0, duePaisa: 0, refundedOrders: 0, refundedPaisa: 0 });
    }
    const sum = (k: keyof Omit<ReportRow, 'period'>) => rows.reduce((s, r) => s + r[k], 0);
    return {
      rows: rows.reverse(),
      total: {
        orders: sum('orders'),
        pages: sum('pages'),
        paidPaisa: sum('paidPaisa'),
        writtenOffPaisa: sum('writtenOffPaisa'),
        duePaisa: sum('duePaisa'),
        refundedOrders: sum('refundedOrders'),
        refundedPaisa: sum('refundedPaisa'),
      },
    };
  }

  /** The same report as CSV, rupees with two decimals, for a spreadsheet. */
  async csv(shopId: string, q: ReportQuery): Promise<string> {
    const { rows, total } = await this.report(shopId, q);
    const rs = (p: number) => (p / 100).toFixed(2);
    const head = [q.group === 'month' ? 'Month' : 'Date', 'Orders', 'Pages printed', 'Paid (Rs)', 'Written off (Rs)', 'Still due (Rs)', 'Refunded orders', 'Refunded (Rs)'];
    const line = (r: Omit<ReportRow, 'period'> & { period: string }) =>
      [r.period, r.orders, r.pages, rs(r.paidPaisa), rs(r.writtenOffPaisa), rs(r.duePaisa), r.refundedOrders, rs(r.refundedPaisa)].join(',');
    return [head.join(','), ...[...rows].reverse().map(line), line({ period: 'Total', ...total })].join('\r\n') + '\r\n';
  }
}

function* periods(q: ReportQuery): Generator<string> {
  if (q.group === 'month') {
    let [y, m] = q.from.split('-').map(Number) as [number, number];
    const [ty, tm] = q.to.split('-').map(Number) as [number, number];
    while (y < ty || (y === ty && m <= tm)) {
      yield `${y}-${String(m).padStart(2, '0')}`;
      if (++m > 12) (m = 1), y++;
    }
    return;
  }
  for (let t = Date.parse(`${q.from}T00:00:00Z`); t <= Date.parse(`${q.to}T00:00:00Z`); t += 86_400_000) yield new Date(t).toISOString().slice(0, 10);
}
