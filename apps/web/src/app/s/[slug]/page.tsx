import type { Metadata } from 'next';
import { formatRupees } from '@qrprint/shared/price';
import { InkStrip } from '@/components/ui';
import { PolicyLinks } from '@/components/policy-page';
import { StartUpload } from '@/components/start-upload';
import { t } from '@/i18n';
import { serverApiOrigin } from '@/lib/api';
import type { ShopView } from '@/lib/types';

export const dynamic = 'force-dynamic';

async function getShop(slug: string): Promise<ShopView | null> {
  const res = await fetch(`${serverApiOrigin()}/api/shops/${encodeURIComponent(slug)}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`shop ${res.status}`);
  return res.json();
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const shop = await getShop((await params).slug).catch(() => null);
  return { title: shop ? `${shop.name} · Print from your phone` : 'Shop not found' };
}

export default async function ShopPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const shop = await getShop(slug);

  if (!shop) {
    return (
      <main className="mx-auto max-w-xl px-4 py-10">
        <InkStrip />
        <p className="mt-6 text-lead">{t.shop.notFound}</p>
      </main>
    );
  }

  const rate = (c: 'bw' | 'color', s: 'single' | 'double') =>
    shop.prices.find((p) => p.layout === 'fit' && p.paperSize === 'A4' && p.colorMode === c && p.sides === s)?.pricePerPagePaisa;
  // A3 and Legal, one line each: "Rs 20 B/W, Rs 60 colour (one side)".
  const sizes = (['A3', 'Legal'] as const)
    .map((size) => ({
      size,
      parts: (['bw', 'color'] as const).flatMap((c) =>
        (['single', 'double'] as const).flatMap((sd) => {
          const p = shop.prices.find((r) => r.layout === 'fit' && r.paperSize === size && r.colorMode === c && r.sides === sd)?.pricePerPagePaisa;
          return p == null ? [] : [`${formatRupees(p)} ${c === 'bw' ? t.shop.bw : t.shop.colour.toLowerCase()} ${sd === 'single' ? t.shop.oneSide.toLowerCase() : t.shop.bothSides.toLowerCase()}`];
        }),
      ),
    }))
    .filter((x) => x.parts.length > 0);
  const passport = (['bw', 'color'] as const)
    .map((c) => ({ c, p: shop.prices.find((p) => p.layout === 'passport' && p.colorMode === c)?.pricePerPagePaisa }))
    .filter((x): x is { c: 'bw' | 'color'; p: number } => x.p != null);
  // An ID card copy costs one single-sided page unless the shop set its own price.
  const idCard = (['bw', 'color'] as const)
    .map((c) => ({ c, p: shop.prices.find((p) => p.layout === 'id_card' && p.colorMode === c)?.pricePerPagePaisa ?? rate(c, 'single') }))
    .filter((x): x is { c: 'bw' | 'color'; p: number } => x.p != null);

  return (
    <main className="mx-auto max-w-xl px-4 pt-8">
      <header>
        <InkStrip />
        <h1 className="mt-5 font-display text-title font-semibold">{shop.name}</h1>
        {shop.address && <p className="mt-1 text-small text-graphite">{shop.address}</p>}
        <p className="mt-3 flex items-center gap-2 text-small font-semibold">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${shop.isOpen ? 'bg-cyan-ink' : 'bg-graphite'}`} />
          <span className={shop.isOpen ? 'text-cyan-ink' : 'text-graphite'}>{shop.isOpen ? t.shop.open : t.shop.closed}</span>
        </p>
      </header>

      <section aria-labelledby="prices" className="mt-8 rounded-sheet border border-hairline bg-sheet">
        <h2 id="prices" className="px-4 pt-4 text-small font-semibold text-graphite">
          {t.shop.pricesTitle}
        </h2>
        <table className="mt-2 w-full text-left">
          <thead>
            <tr className="text-small text-graphite">
              <th scope="col" className="w-1/3 px-4 pb-2 font-normal">
                <span className="sr-only">Colour</span>
              </th>
              <th scope="col" className="px-4 pb-2 font-normal">{t.shop.oneSide}</th>
              <th scope="col" className="px-4 pb-2 font-normal">{t.shop.bothSides}</th>
            </tr>
          </thead>
          <tbody>
            {(['bw', 'color'] as const).map((c) => (
              <tr key={c} className="border-t border-hairline">
                <th scope="row" className="px-4 py-3 font-semibold">{c === 'bw' ? t.shop.bw : t.shop.colour}</th>
                {(['single', 'double'] as const).map((s) => {
                  const r = rate(c, s);
                  return (
                    <td key={s} className="figures px-4 py-3 text-lead">
                      {r == null ? <span className="text-graphite">–</span> : formatRupees(r)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {sizes.map((x) => (
          <p key={x.size} className="border-t border-hairline px-4 py-3 text-small">
            <span className="font-semibold">{t.shop.sizePrices(x.size)}:</span> <span className="text-graphite">{x.parts.join(', ')}</span>
          </p>
        ))}
        {passport.length > 0 && (
          <p className="border-t border-hairline px-4 py-3 text-small">
            <span className="font-semibold">{t.shop.passportPrices}:</span>{' '}
            <span className="text-graphite">
              {t.shop.passportPerSheet(passport.map((x) => `${formatRupees(x.p)} ${x.c === 'bw' ? t.shop.bw : t.shop.colour.toLowerCase()}`).join(', '))}
            </span>
          </p>
        )}
        {idCard.length > 0 && (
          <p className="border-t border-hairline px-4 py-3 text-small">
            <span className="font-semibold">{t.shop.idCardPrices}:</span>{' '}
            <span className="text-graphite">{t.shop.idCardPerSheet(idCard.map((x) => `${formatRupees(x.p)} ${x.c === 'bw' ? t.shop.bw : t.shop.colour.toLowerCase()}`).join(', '))}</span>
          </p>
        )}
        <p className="border-t border-hairline px-4 py-3 text-small text-graphite">{t.shop.minOrder(shop.minOrderPaisa)}</p>
      </section>

      <p className="mt-6 text-base">{t.shop.how}</p>
      <p className="mt-2 text-small text-graphite">
        {t.shop.privacy}{' '}
        <a href="/privacy" className="font-semibold text-cyan-ink underline underline-offset-4">
          {t.shop.privacyLink}
        </a>
      </p>
      {!shop.isOpen && (
        <p className="mt-4 text-small text-graphite">
          {shop.nextOpening ? t.shop.opensAt(t.shop.when(shop.nextOpening, t.settings.hours.days[shop.nextOpening.day])) : t.shop.closedNote}
        </p>
      )}
      {shop.isOpen && !shop.printerOnline && (
        <p className="mt-4 flex items-start gap-2 text-small text-graphite">
          <span aria-hidden className="mt-1.5 h-2 w-2 flex-none rounded-full bg-yellow-ink" />
          {t.shop.printerOffline}
        </p>
      )}

      <StartUpload slug={shop.slug} disabled={!shop.isOpen} />
      <PolicyLinks />
    </main>
  );
}
