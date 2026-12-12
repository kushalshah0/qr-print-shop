'use client';

import { formatRupees } from '@qrprint/shared/price';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import type { OrderFileView } from '@/lib/types';
import { ErrorNote, Segmented, Spinner } from '../ui';

export interface FileOptions {
  copies?: number;
  colorMode?: 'bw' | 'color';
  sides?: 'single' | 'double';
  pageRange?: string | null;
}

function Thumb({ file }: { file: Pick<OrderFileView, 'thumbnailUrl' | 'kind'> | null }) {
  return (
    <div className="flex h-[72px] w-14 flex-none items-center justify-center overflow-hidden rounded-[3px] border border-hairline bg-paper">
      {file?.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={file.thumbnailUrl} alt="" className="h-full w-full object-cover" />
      ) : (
        <svg aria-hidden viewBox="0 0 24 24" className="h-6 w-6 text-graphite" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M6 3h8l4 4v14H6z" />
          <path d="M14 3v4h4" />
        </svg>
      )}
    </div>
  );
}

/** A file still on its way to R2. */
export function UploadingRow({ name, pct, error, onDismiss }: { name: string; pct: number; error: string | null; onDismiss: () => void }) {
  return (
    <li className="flex gap-3 px-4 py-4">
      <Thumb file={null} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">{name}</p>
        {error ? (
          <div className="mt-1 flex items-start justify-between gap-3">
            <ErrorNote>{error}</ErrorNote>
            <button className="min-h-11 text-small font-semibold text-graphite underline" onClick={onDismiss}>
              {t.files.remove}
            </button>
          </div>
        ) : (
          <>
            <p className="mt-1 text-small text-graphite">{t.files.uploading(pct)}</p>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-paper" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={name}>
              <div className="h-full bg-cyan-ink transition-[width] duration-200" style={{ width: `${pct}%` }} />
            </div>
          </>
        )}
      </div>
    </li>
  );
}

/** A file on the server: checking, rejected, or ready with its print options. */
export function FileRow({
  file,
  onChange,
  onRemove,
}: {
  file: OrderFileView;
  onChange: (opts: FileOptions) => Promise<string | null>;
  onRemove: () => void;
}) {
  const [copies, setCopies] = useState(file.copies);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [range, setRange] = useState(file.pageRange ?? '');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [optError, setOptError] = useState<string | null>(null);
  const copiesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Server is the source of truth once it answers.
  useEffect(() => setCopies(file.copies), [file.copies]);
  useEffect(() => setRange(file.pageRange ?? ''), [file.pageRange]);

  const ready = file.status === 'processed';
  const rejected = file.status === 'rejected';
  const isPdf = file.kind === 'pdf';

  function changeCopies(next: number) {
    const value = Math.min(100, Math.max(1, next));
    setCopies(value);
    // Several quick taps become one request.
    if (copiesTimer.current) clearTimeout(copiesTimer.current);
    copiesTimer.current = setTimeout(async () => setOptError(await onChange({ copies: value })), 350);
  }

  async function set(opts: FileOptions) {
    setOptError(await onChange(opts));
  }

  async function applyRange(e: React.FormEvent) {
    e.preventDefault();
    const err = await onChange({ pageRange: range.trim() || null });
    setRangeError(err);
    if (!err) setRangeOpen(false);
  }

  return (
    <li className="px-4 py-4">
      <div className="flex gap-3">
        <Thumb file={file} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 truncate font-semibold">{file.name}</p>
            {ready && <p className="figures flex-none text-lead">{formatRupees(file.pricePaisa)}</p>}
          </div>
          {file.status === 'processing' && (
            <p className="mt-1 flex items-center gap-2 text-small text-graphite">
              <Spinner className="h-3 w-3" /> {t.files.checking}
            </p>
          )}
          {ready && (
            <p className="mt-1 text-small text-graphite">
              {isPdf ? t.files.pages(file.pageCount ?? 0) : t.files.photo}
              {isPdf && file.pageRange ? ` · ${t.files.pageRange.toLowerCase()} ${file.pageRange}` : ''}
            </p>
          )}
          {rejected && (
            <div className="mt-1 flex items-start justify-between gap-3">
              <ErrorNote>{file.error}</ErrorNote>
            </div>
          )}
          {ready && file.error && <ErrorNote className="mt-1">{file.error}</ErrorNote>}
        </div>
      </div>

      {ready && (
        <div className="mt-4 grid gap-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-small font-semibold text-graphite" id={`copies-${file.id}`}>
              {t.files.copies}
            </span>
            <div className="flex items-center rounded-sheet border border-hairline" role="group" aria-labelledby={`copies-${file.id}`}>
              <button className="h-11 w-12 text-lead disabled:opacity-40" aria-label={t.files.lessCopies} disabled={copies <= 1} onClick={() => changeCopies(copies - 1)}>
                −
              </button>
              <output className="figures w-10 text-center text-lead" aria-live="polite">
                {copies}
              </output>
              <button className="h-11 w-12 text-lead disabled:opacity-40" aria-label={t.files.moreCopies} disabled={copies >= 100} onClick={() => changeCopies(copies + 1)}>
                +
              </button>
            </div>
          </div>
          <div className="grid gap-2">
            <Segmented
              label={t.files.colour}
              value={file.colorMode}
              onChange={(colorMode) => set({ colorMode })}
              options={[
                { value: 'bw', label: t.shop.bw },
                { value: 'color', label: t.shop.colour },
              ]}
            />
            <Segmented
              label={t.files.sides}
              value={file.sides}
              onChange={(sides) => set({ sides })}
              options={[
                { value: 'single', label: t.shop.oneSide },
                { value: 'double', label: t.shop.bothSides },
              ]}
            />
          </div>
          {isPdf &&
            (rangeOpen ? (
              <form onSubmit={applyRange} className="grid gap-2">
                <label htmlFor={`range-${file.id}`} className="text-small font-semibold text-graphite">
                  {t.files.pageRange}
                </label>
                <div className="flex gap-2">
                  <input
                    id={`range-${file.id}`}
                    value={range}
                    onChange={(e) => setRange(e.target.value)}
                    inputMode="numeric"
                    placeholder={t.files.pageRangeHint}
                    autoFocus
                    aria-describedby={rangeError ? `range-err-${file.id}` : undefined}
                    className="figures min-h-11 min-w-0 flex-1 rounded-sheet border border-hairline bg-sheet px-3 text-lead"
                  />
                  <button type="submit" className="min-h-11 rounded-sheet bg-toner px-4 text-small font-semibold text-white">
                    {t.files.applyPages}
                  </button>
                </div>
                {rangeError && (
                  <div id={`range-err-${file.id}`}>
                    <ErrorNote>{rangeError}</ErrorNote>
                  </div>
                )}
              </form>
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-small text-graphite">
                  <span className="font-semibold">{t.files.pageRange}:</span> {file.pageRange || t.files.allPages}
                </span>
                <button className="min-h-11 text-small font-semibold text-cyan-ink underline-offset-4 hover:underline" onClick={() => setRangeOpen(true)}>
                  {t.files.changePages}
                </button>
              </div>
            ))}
          {optError && <ErrorNote>{optError}</ErrorNote>}
        </div>
      )}

      {(ready || rejected) && (
        <div className="mt-1 flex justify-end">
          <button className="min-h-11 text-small text-graphite underline-offset-4 hover:underline" aria-label={t.files.removeNamed(file.name)} onClick={onRemove}>
            {t.files.remove}
          </button>
        </div>
      )}
    </li>
  );
}
