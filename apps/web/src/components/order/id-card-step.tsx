'use client';

import { DETECT_SIZE, detectCard } from '@qrprint/shared/card-detect';
import { PAPER_MM, type PaperSize } from '@qrprint/shared/enums';
import { idSheet, type IdDoc, type Pixels, printedSize, type Quad, quadAspect, warp } from '@qrprint/shared/id-card';
import { formatRupees } from '@qrprint/shared/price';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import type { OrderView } from '@/lib/types';
import { declaredType, put } from '@/lib/uploads';
import { BottomBar, Button, ErrorNote, Segmented, Spinner } from '../ui';
import { CornerEditor } from './corner-editor';

const PHOTO_ACCEPT = '.jpg,.jpeg,.png,.heic,.heif,image/jpeg,image/png,image/heic,image/heif';
const MAX_BYTES = 25 * 1024 * 1024;

interface SidePhoto {
  file: File;
  url: string;
  aspect: number;
  corners: Quad;
  found: boolean;
  /** A smaller copy for the live preview. */
  pixels: Pixels;
}

/** Longer side of the copy kept for the preview. */
const PREVIEW_SOURCE = 900;

function pixelsOf(bitmap: ImageBitmap, max: number): Pixels {
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, width: w, height: h, channels: 4 };
}

/** Decode the photo (upright, as the browser shows it) and look for the document's corners. */
async function readPhoto(file: File): Promise<SidePhoto> {
  const bitmap = await createImageBitmap(file);
  const aspect = bitmap.width / bitmap.height;
  const small = pixelsOf(bitmap, DETECT_SIZE);
  const pixels = pixelsOf(bitmap, PREVIEW_SOURCE);
  bitmap.close();
  const { corners, found } = detectCard(small.data as Uint8ClampedArray, small.width, small.height);
  return { file, url: URL.createObjectURL(file), aspect, corners, found, pixels };
}

/** The printed page, drawn on the phone the way the server will build it (same geometry, same straightening). */
function PagePreview({ doc, paper, front, back }: { doc: IdDoc; paper: PaperSize; front: SidePhoto; back: SidePhoto | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const page = PAPER_MM[paper];
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const W = Math.round(Math.min(2, window.devicePixelRatio || 1) * 300);
    const scale = W / page.w;
    c.width = W;
    c.height = Math.round(page.h * scale);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    const size = (p: SidePhoto) => printedSize(doc, quadAspect(p.corners, p.aspect), paper);
    const fSize = size(front);
    const sheet = idSheet(doc, fSize, back ? size(back) : fSize, paper);
    const draw = (p: SidePhoto, r: { x: number; y: number; w: number; h: number }) => {
      const w = Math.max(1, Math.round(r.w * scale));
      const h = Math.max(1, Math.round(r.h * scale));
      ctx.putImageData(new ImageData(warp(p.pixels, p.corners, w, h) as Uint8ClampedArray<ArrayBuffer>, w, h), Math.round(r.x * scale), Math.round(r.y * scale));
    };
    draw(front, sheet.front);
    if (back) draw(back, sheet.back);
    else {
      ctx.fillStyle = '#eef1f0';
      ctx.fillRect(sheet.back.x * scale, sheet.back.y * scale, sheet.back.w * scale, sheet.back.h * scale);
    }
    ctx.strokeStyle = '#9ea7ae';
    ctx.setLineDash([4, 4]);
    for (const l of sheet.cutLines) {
      ctx.beginPath();
      ctx.moveTo(l.x1 * scale, l.y1 * scale);
      ctx.lineTo(l.x2 * scale, l.y2 * scale);
      ctx.stroke();
    }
  }, [doc, paper, front, back, page]);
  return <canvas ref={canvas} role="img" aria-label={t.idCard.preview} className="mx-auto block w-full max-w-[300px] rounded-[3px] border border-hairline bg-sheet shadow-sm" />;
}

/** "Turn": the corner that counts as top left moves one place, so the printout turns by 90°. */
const turn = (q: Quad): Quad => [q[3], q[0], q[1], q[2]];

function Side({ label, photo, onPhoto, onCorners }: { label: string; photo: SidePhoto | null; onPhoto: (f: File) => void; onCorners: (q: Quad) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <section className="mt-6" aria-label={label}>
      <h2 className="font-display text-lead font-semibold">{label}</h2>
      <input
        ref={input}
        type="file"
        accept={PHOTO_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPhoto(f);
          e.target.value = '';
        }}
      />
      {photo ? (
        <div className="mt-2 grid gap-2">
          <CornerEditor src={photo.url} aspect={photo.aspect} corners={photo.corners} side={label} onChange={onCorners} />
          <p className="text-small text-graphite">{photo.found ? t.idCard.found : t.idCard.notFound}</p>
          <p className="text-small text-graphite">{t.idCard.turnHint}</p>
          <div className="flex gap-2">
            <Button variant="outline" type="button" onClick={() => onCorners(turn(photo.corners))}>
              {t.idCard.turn}
            </Button>
            <Button variant="outline" type="button" onClick={() => input.current?.click()}>
              {t.idCard.retake}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" type="button" className="mt-2 w-full" onClick={() => input.current?.click()}>
          {t.idCard.take(label)}
        </Button>
      )}
    </section>
  );
}

/** ID card copy: document type, front photo, back photo, corners; then both photos go straight to storage. */
export function IdCardStep({ order, apply }: { order: OrderView; apply: (o: OrderView) => void }) {
  const router = useRouter();
  const [doc, setDoc] = useState<IdDoc>('card');
  const [paper, setPaper] = useState<PaperSize>('A4');
  const [colour, setColour] = useState<'bw' | 'color'>('bw');
  // A copy costs the shop's ID card price (A4), else one single-sided page of that paper.
  const rate = (p: PaperSize, c: 'bw' | 'color') =>
    (p === 'A4' ? order.layoutPrices.find((r) => r.layout === 'id_card' && r.colorMode === c)?.pricePerPagePaisa : undefined) ??
    order.pagePrices.find((r) => r.paperSize === p && r.colorMode === c && r.sides === 'single')?.pricePerPagePaisa;
  const papers = (['A4', 'A3', 'Legal'] as const).filter((p) => p === 'A4' || order.pagePrices.some((r) => r.paperSize === p));
  const price = rate(paper, colour);
  const [front, setFront] = useState<SidePhoto | null>(null);
  const [back, setBack] = useState<SidePhoto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const filesUrl = `/s/${order.shop.slug}/o/${order.id}`;

  // Let go of the photos' object URLs when leaving.
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  async function pick(file: File, set: (p: SidePhoto) => void) {
    setError(null);
    if (file.size > MAX_BYTES) return setError(t.files.tooBig(file.name));
    try {
      const p = await readPhoto(file);
      urls.current.push(p.url);
      set(p);
    } catch {
      setError(t.idCard.cantOpen);
    }
  }

  async function submit() {
    if (!front || !back) return;
    setError(null);
    setPct(0);
    try {
      const side = (p: SidePhoto) => ({ fileName: p.file.name.slice(0, 200) || 'photo.jpg', contentType: declaredType(p.file) ?? 'image/jpeg', size: p.file.size, corners: p.corners });
      const f = side(front);
      const b = side(back);
      const slot = await api<{ fileId: string; front: { uploadUrl: string }; back: { uploadUrl: string } }>(`/orders/${order.id}/id-cards`, {
        method: 'POST',
        json: { doc, front: f, back: b, paperSize: paper, colorMode: colour },
      });
      const done = [0, 0];
      const total = front.file.size + back.file.size;
      const progress = (i: number, size: number) => (p: number) => {
        done[i] = (p / 100) * size;
        setPct(Math.round(((done[0]! + done[1]!) / total) * 100));
      };
      await Promise.all([
        put(slot.front.uploadUrl, front.file, f.contentType, progress(0, front.file.size)),
        put(slot.back.uploadUrl, back.file, b.contentType, progress(1, back.file.size)),
      ]);
      apply(await api<OrderView>(`/orders/${order.id}/files`, { method: 'POST', json: { fileId: slot.fileId } }));
      router.replace(filesUrl);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
      setPct(null);
    }
  }

  return (
    <>
      <h1 className="mt-4 font-display text-title font-semibold">{t.idCard.title}</h1>
      <p className="mt-1 text-base">{t.idCard.intro}</p>
      <p className="mt-2 text-small text-graphite">{t.idCard.privacy}</p>

      <div className="mt-5 grid gap-2">
        <span className="text-small font-semibold text-graphite">{t.idCard.docLabel}</span>
        <Segmented
          label={t.idCard.docLabel}
          value={doc}
          onChange={setDoc}
          options={[
            { value: 'card' as const, label: t.idCard.docs.card },
            { value: 'paper' as const, label: t.idCard.docs.paper },
          ]}
        />
        <p className="text-small text-graphite">{t.idCard.docHints[doc]}</p>
      </div>

      <Side label={t.idCard.front} photo={front} onPhoto={(f) => pick(f, setFront)} onCorners={(q) => front && setFront({ ...front, corners: q })} />
      {front && <Side label={t.idCard.back} photo={back} onPhoto={(f) => pick(f, setBack)} onCorners={(q) => back && setBack({ ...back, corners: q })} />}

      <div className="mt-6 grid gap-2">
        {papers.length > 1 && (
          <>
            <span className="text-small font-semibold text-graphite">{t.files.paper}</span>
            <Segmented label={t.files.paper} value={paper} onChange={setPaper} options={papers.map((p) => ({ value: p, label: t.files.paperNames[p]! }))} />
          </>
        )}
        {order.colourPrinter !== 'none' && (
          <>
            <span className="text-small font-semibold text-graphite">{t.files.colour}</span>
            <Segmented
              label={t.files.colour}
              value={colour}
              onChange={setColour}
              options={[
                { value: 'bw' as const, label: t.shop.bw },
                { value: 'color' as const, label: t.shop.colour },
              ]}
            />
            {colour === 'color' && order.colourPrinter === 'offline' && <p className="text-small text-graphite">{t.files.colourOffline}</p>}
          </>
        )}
      </div>

      {front && (
        <section className="mt-6" aria-labelledby="id-preview">
          <h2 id="id-preview" className="font-display text-lead font-semibold">
            {t.idCard.preview}
          </h2>
          <p className="mt-1 text-small text-graphite">{t.idCard.previewHint}</p>
          <div className="mt-3 rounded-sheet bg-paper p-3">
            <PagePreview doc={doc} paper={paper} front={front} back={back} />
          </div>
          <p className="figures mt-3 text-lead font-semibold" aria-live="polite">
            {price != null ? t.idCard.priceLine(price, paper, colour === 'bw' ? t.shop.bw : t.shop.colour) : ''}
          </p>
        </section>
      )}
      {price == null && <ErrorNote className="mt-4">{t.idCard.notOffered}</ErrorNote>}

      {error && <ErrorNote className="mt-4">{error}</ErrorNote>}
      <Button variant="quiet" className="mt-4" onClick={() => router.push(filesUrl)}>
        {t.idCard.back2}
      </Button>

      <BottomBar>
        <Button className="w-full" disabled={!front || !back || price == null} busy={pct !== null} onClick={submit}>
          {pct !== null && <Spinner />}
          {pct !== null ? t.idCard.uploading(pct) : price != null ? `${t.idCard.add} · ${formatRupees(price)}` : t.idCard.add}
        </Button>
      </BottomBar>
    </>
  );
}
