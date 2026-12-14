'use client';

import { N_UP_COUNTS, PASSPORT_COUNTS } from '@qrprint/shared/layouts';
import { splitColour } from '@qrprint/shared/mixed-colour';
import { formatRupees } from '@qrprint/shared/price';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import type { OrderFileView, OrderView } from '@/lib/types';
import { ErrorNote, Segmented, Spinner } from '../ui';

export interface FileOptions {
  copies?: number;
  colorMode?: 'bw' | 'color';
  sides?: 'single' | 'double';
  pageRange?: string | null;
  layout?: 'fit' | 'passport' | 'n_up';
  paperSize?: 'A4' | 'A3' | 'Legal';
  perPage?: number | null;
  colorPages?: string | null;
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
  layoutPrices = [],
  pagePrices = [],
  colourPrinter = 'ok',
  onChange,
  onRemove,
}: {
  file: OrderFileView;
  layoutPrices?: OrderView['layoutPrices'];
  pagePrices?: OrderView['pagePrices'];
  colourPrinter?: OrderView['colourPrinter'];
  onChange: (opts: FileOptions) => Promise<string | null>;
  onRemove: () => void;
}) {
  const [copies, setCopies] = useState(file.copies);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [range, setRange] = useState(file.pageRange ?? '');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [optError, setOptError] = useState<string | null>(null);
  const [colourOpen, setColourOpen] = useState(false);
  const [colourPages, setColourPages] = useState(file.colorPages ?? '');
  const [colourError, setColourError] = useState<string | null>(null);
  const copiesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Server is the source of truth once it answers.
  useEffect(() => setCopies(file.copies), [file.copies]);
  useEffect(() => setRange(file.pageRange ?? ''), [file.pageRange]);
  useEffect(() => setColourPages(file.colorPages ?? ''), [file.colorPages]);

  const ready = file.status === 'processed';
  const rejected = file.status === 'rejected';
  const isPdf = file.kind === 'pdf';
  const isPhoto = file.kind === 'photo';
  const isIdCard = file.layout === 'id_card';
  // A photo (new layout) or ID card copy (new paper) goes back to the worker; keep its options on screen meanwhile.
  const building = file.status === 'processing' && (isPhoto || (isIdCard && file.kind === 'id_card'));
  // Paper sizes the shop has a price for (A4 always); photo layouts are A4 only.
  const papers = (['A4', 'A3', 'Legal'] as const).filter((p) => p === 'A4' || pagePrices.some((r) => r.paperSize === p));
  const passportPrices = layoutPrices.filter((p) => p.layout === 'passport');
  const passportColours = new Set(passportPrices.map((p) => p.colorMode));
  const layoutOptions = [
    { value: 'fit' as const, label: t.files.layouts.fit },
    { value: 'n_up' as const, label: t.files.layouts.n_up },
    ...(passportPrices.length ? [{ value: 'passport' as const, label: t.files.layouts.passport }] : []),
  ];
  const layout = file.layout === 'id_card' ? 'fit' : file.layout;
  const passportRate = passportPrices.find((p) => p.colorMode === file.colorMode)?.pricePerPagePaisa;
  // Mixed colour: a PDF of more than one page, printed as is.
  const canMix = isPdf && (file.pageCount ?? 0) > 1 && layout === 'fit' && colourPrinter !== 'none';
  const mixed = !!file.colorPages;
  const colourValue = mixed || colourOpen ? ('mixed' as const) : file.colorMode;
  const detected = file.detectedColorPages || null;
  let mixedSplit: { colour: number; bw: number } | null = null;
  if (mixed && file.pageCount) {
    try {
      const split = splitColour(file.pageRange, file.colorPages!, file.pageCount, file.sides);
      mixedSplit = { colour: split.colourPages.length, bw: file.billablePages - split.colourPages.length };
    } catch {
      // The server's error is shown instead.
    }
  }

  function chooseColour(next: 'bw' | 'color' | 'mixed') {
    if (next !== 'mixed') {
      setColourOpen(false);
      return set({ colorMode: next });
    }
    // Start from the pages the server found; otherwise the customer types them.
    if (detected) return set({ colorPages: detected });
    setColourError(null);
    setColourOpen(true);
  }

  async function applyColourPages(e: React.FormEvent) {
    e.preventDefault();
    const err = await onChange({ colorPages: colourPages.trim() || null });
    setColourError(err);
    if (!err) setColourOpen(false);
  }

  function chooseLayout(next: 'fit' | 'passport' | 'n_up') {
    // Layouts print on A4; passport sheets come in the colours the shop prices them in.
    const paper = next !== 'fit' && file.paperSize !== 'A4' ? { paperSize: 'A4' as const } : {};
    if (next === 'passport' && !passportColours.has(file.colorMode)) {
      return set({ layout: next, ...paper, colorMode: passportColours.has('color') ? 'color' : 'bw' });
    }
    return set({ layout: next, ...paper });
  }

  const photoLine =
    layout === 'passport' ? t.files.layoutLine.passport(file.perPage ?? 0) : layout === 'n_up' ? t.files.layoutLine.n_up(file.perPage ?? 0) : t.files.photo;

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
            <p className="mt-1 flex items-center gap-2 text-small text-graphite" role="status">
              <Spinner className="h-3 w-3" /> {building ? t.files.building : isIdCard ? t.idCard.straightening : t.files.checking}
            </p>
          )}
          {ready && (
            <p className="mt-1 text-small text-graphite">
              {isIdCard ? t.idCard.line(file.doc, file.paperSize) : isPdf ? t.files.pages(file.pageCount ?? 0) : photoLine}
              {isPdf && file.pageRange ? ` · ${t.files.pageRange.toLowerCase()} ${file.pageRange}` : ''}
              {mixedSplit ? ` · ${t.files.mixedPrice(mixedSplit.colour, mixedSplit.bw)}` : ''}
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

      {(ready || building) && (
        <fieldset disabled={building} className="mt-4 grid min-w-0 gap-3 disabled:opacity-60">
          {isPhoto && (
            <div className="grid gap-2">
              <span className="text-small font-semibold text-graphite">{t.files.layout}</span>
              <Segmented label={t.files.layout} value={layout} onChange={chooseLayout} options={layoutOptions} />
              {layout === 'n_up' && (
                <Segmented
                  label={t.files.perPage}
                  value={String(file.perPage ?? 2)}
                  onChange={(v) => set({ perPage: Number(v) })}
                  options={N_UP_COUNTS.map((n) => ({ value: String(n), label: `${n} ${t.files.perPageShort}` }))}
                />
              )}
              {layout === 'passport' && (
                <Segmented
                  label={t.files.passportCount}
                  value={String(file.perPage ?? 8)}
                  onChange={(v) => set({ perPage: Number(v) })}
                  options={PASSPORT_COUNTS.map((n) => ({ value: String(n), label: String(n) }))}
                />
              )}
              {layout !== 'fit' && (
                <p className="text-small text-graphite">
                  {layout === 'passport' ? t.files.passportHint : t.files.nUpHint}
                  {layout === 'passport' && passportRate != null && <> {t.files.passportPrice(passportRate)}.</>}
                </p>
              )}
            </div>
          )}
          <div className="flex items-center justify-between gap-4">
            <span className="text-small font-semibold text-graphite" id={`copies-${file.id}`}>
              {layout === 'fit' || isIdCard ? t.files.copies : t.files.sheets}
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
            {colourPrinter !== 'none' && (
              <Segmented
                label={t.files.colour}
                value={colourValue}
                onChange={chooseColour}
                options={[
                  { value: 'bw' as const, label: t.shop.bw },
                  { value: 'color' as const, label: t.shop.colour },
                  ...(canMix ? [{ value: 'mixed' as const, label: t.files.mixed }] : []),
                ].filter((o) => layout !== 'passport' || o.value === 'mixed' || passportColours.has(o.value))}
              />
            )}
            {canMix && !mixed && !colourOpen && file.colorMode === 'bw' && detected && (
              <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-sheet bg-paper px-3 py-2 text-small">
                <span>{t.files.detected(detected)}</span>
                <button className="min-h-11 font-semibold text-cyan-ink underline-offset-4 hover:underline" onClick={() => set({ colorPages: detected })}>
                  {t.files.useDetected}
                </button>
              </div>
            )}
            {(mixed || colourOpen) &&
              (colourOpen ? (
                <form onSubmit={applyColourPages} className="grid gap-2">
                  <label htmlFor={`colour-${file.id}`} className="text-small font-semibold text-graphite">
                    {t.files.colourPages}
                  </label>
                  <div className="flex gap-2">
                    <input
                      id={`colour-${file.id}`}
                      value={colourPages}
                      onChange={(e) => setColourPages(e.target.value)}
                      inputMode="numeric"
                      placeholder={t.files.colourPagesHint}
                      autoFocus
                      aria-describedby={colourError ? `colour-err-${file.id}` : undefined}
                      className="figures min-h-11 min-w-0 flex-1 rounded-sheet border border-hairline bg-sheet px-3 text-lead"
                    />
                    <button type="submit" className="min-h-11 rounded-sheet bg-toner px-4 text-small font-semibold text-white">
                      {t.files.applyPages}
                    </button>
                  </div>
                  {colourError && (
                    <div id={`colour-err-${file.id}`}>
                      <ErrorNote>{colourError}</ErrorNote>
                    </div>
                  )}
                </form>
              ) : (
                <div className="grid gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-small text-graphite">
                      <span className="font-semibold">{t.files.colourPages}:</span> {file.colorPages?.replace(/,\s*/g, ', ')}
                    </span>
                    <button className="min-h-11 text-small font-semibold text-cyan-ink underline-offset-4 hover:underline" onClick={() => setColourOpen(true)}>
                      {t.files.changeColourPages}
                    </button>
                  </div>
                  <p className="text-small text-graphite">{t.files.mixedNote}</p>
                </div>
              ))}
            {colourPrinter === 'offline' && (mixed || file.colorMode === 'color') && <p className="text-small text-graphite">{t.files.colourOffline}</p>}
            {papers.length > 1 && (layout === 'fit' || isIdCard) && (
              <Segmented
                label={t.files.paper}
                value={file.paperSize}
                onChange={(paperSize) => set({ paperSize })}
                options={papers.map((p) => ({ value: p, label: t.files.paperNames[p]! }))}
              />
            )}
            {layout === 'fit' && !isIdCard && (
              <Segmented
                label={t.files.sides}
                value={file.sides}
                onChange={(sides) => set({ sides })}
                options={[
                  { value: 'single', label: t.shop.oneSide },
                  { value: 'double', label: t.shop.bothSides },
                ]}
              />
            )}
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
        </fieldset>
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
