'use client';

import { useEffect, useRef, useState } from 'react';

export interface Bar {
  key: string; // e.g. 2026-12-12
  label: string; // e.g. 12 Dec
  value: number;
}

const HEIGHT = 180;
const PAD = { top: 12, right: 8, bottom: 26, left: 44 };

/** Round the axis top up to 1, 2 or 5 × 10^n so ticks are clean numbers. */
function niceMax(max: number): number {
  if (max <= 0) return 4;
  const pow = 10 ** Math.floor(Math.log10(max));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * pow >= max)! * pow;
  return step;
}

/**
 * One series of daily columns: thin bars (≤ 24 px, 4 px rounded tops, square at the baseline),
 * hairline grid, a tooltip per bar, and a table view for exact numbers and screen readers.
 */
export function BarChart({ title, bars, format, tickFormat = format }: { title: string; bars: Bar[]; format: (v: number) => string; tickFormat?: (v: number) => string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const max = niceMax(Math.max(0, ...bars.map((b) => b.value)));
  const ticks = [0, max / 2, max].filter((v) => Number.isInteger(v)); // no "2.5 orders"
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const band = plotW / Math.max(1, bars.length);
  const barW = Math.max(2, Math.min(24, band - 2)); // 2 px of surface between neighbours
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const total = bars.reduce((s, b) => s + b.value, 0);
  const peak = bars.reduce((best, b, i) => (b.value > (bars[best]?.value ?? -1) ? i : best), 0);
  const labelAt = new Set([0, Math.floor((bars.length - 1) / 2), bars.length - 1]);

  return (
    <figure className="rounded-sheet border border-hairline bg-sheet p-4">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{title}</span>
        <span className="figures text-small text-graphite">30 days: {format(total)}</span>
      </figcaption>
      <div ref={wrap} className="relative mt-3" onMouseLeave={() => setHover(null)}>
        <svg width={width} height={HEIGHT} role="img" aria-label={`${title}. Total ${format(total)}; highest ${format(bars[peak]?.value ?? 0)} on ${bars[peak]?.label ?? ''}.`}>
          {ticks.map((tk) => (
            <g key={tk}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(tk)} y2={y(tk)} stroke="var(--color-hairline)" strokeWidth={1} />
              <text x={PAD.left - 6} y={y(tk)} dy="0.32em" textAnchor="end" className="figures fill-graphite text-[12px]">
                {tickFormat(tk)}
              </text>
            </g>
          ))}
          {bars.map((b, i) => {
            const x = PAD.left + i * band + (band - barW) / 2;
            const top = y(b.value);
            const h = PAD.top + plotH - top;
            const r = Math.min(4, h, barW / 2);
            return (
              <g key={b.key}>
                {b.value > 0 && (
                  <path
                    d={`M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z`}
                    fill="var(--color-chart)"
                    opacity={hover === null || hover === i ? 1 : 0.45}
                  />
                )}
                {/* Hit target: the whole column band, taller and wider than the bar. */}
                <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                {labelAt.has(i) && (
                  <text x={x + barW / 2} y={HEIGHT - 8} textAnchor={i === 0 ? 'start' : i === bars.length - 1 ? 'end' : 'middle'} className="fill-graphite text-[12px]">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {hover !== null && bars[hover] && (
          <div
            role="status"
            className="pointer-events-none absolute -translate-x-1/2 rounded-sheet border border-hairline bg-sheet px-2.5 py-1.5 text-small shadow-sm"
            style={{ left: Math.min(Math.max(PAD.left + hover * band + band / 2, 60), width - 60), top: Math.max(0, y(bars[hover].value) - 52) }}
          >
            <span className="block text-graphite">{bars[hover].label}</span>
            <span className="figures font-semibold">{format(bars[hover].value)}</span>
          </div>
        )}
      </div>
      <details className="mt-2 text-small">
        <summary className="min-h-11 cursor-pointer content-center text-cyan-ink">Show as table</summary>
        <table className="figures mt-2 w-full max-w-sm">
          <thead>
            <tr className="text-left text-graphite">
              <th className="py-1 font-normal">Day</th>
              <th className="py-1 text-right font-normal">{title}</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b) => (
              <tr key={b.key} className="border-t border-hairline">
                <td className="py-1">{b.label}</td>
                <td className="py-1 text-right">{format(b.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
