'use client';

import type { Point, Quad } from '@qrprint/shared/id-card';
import { useRef } from 'react';
import { t } from '@/i18n';

/**
 * The photo with the document's outline and four corner handles. Drag a handle (finger or
 * mouse), or focus it and use the arrow keys. Corners are fractions of the photo's size.
 */
export function CornerEditor({
  src,
  aspect,
  corners,
  side,
  onChange,
}: {
  src: string;
  /** Photo width / height, after EXIF rotation. */
  aspect: number;
  corners: Quad;
  side: string;
  onChange: (q: Quad) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));

  function move(i: number, p: Point) {
    const next = [...corners] as Quad;
    next[i] = [clamp(p[0]), clamp(p[1])];
    onChange(next);
  }

  function onPointer(i: number, e: React.PointerEvent) {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    move(i, [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]);
  }

  function onKey(i: number, e: React.KeyboardEvent) {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const delta = d[e.key];
    if (!delta) return;
    e.preventDefault();
    move(i, [corners[i]![0] + delta[0], corners[i]![1] + delta[1]]);
  }

  const points = corners.map(([x, y]) => `${x * 1000},${y * 1000}`).join(' ');
  return (
    <div ref={box} className="relative w-full touch-none select-none overflow-hidden rounded-sheet bg-toner" style={{ aspectRatio: String(aspect) }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" className="absolute inset-0 h-full w-full" draggable={false} />
      <svg aria-hidden viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        <polygon points={points} fill="rgba(10,124,140,0.18)" stroke="#0A7C8C" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {/* A mark on the top edge, so "Turn" has something to show. */}
        <line
          x1={corners[0][0] * 1000}
          y1={corners[0][1] * 1000}
          x2={corners[1][0] * 1000}
          y2={corners[1][1] * 1000}
          stroke="#E8B10E"
          strokeWidth="5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {corners.map(([x, y], i) => (
        <button
          key={i}
          type="button"
          aria-label={t.idCard.corner(side, t.idCard.corners[i]!)}
          className="absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full focus-visible:outline-3 focus-visible:outline-yellow-ink active:cursor-grabbing"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            onPointer(i, e);
          }}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && onPointer(i, e)}
          onKeyDown={(e) => onKey(i, e)}
        >
          <span className="h-5 w-5 rounded-full border-2 border-white bg-cyan-ink shadow" />
        </button>
      ))}
    </div>
  );
}
