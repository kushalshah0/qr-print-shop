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

  const rate = (c: 'bw' | 'color', s: 'single' | 'double') => shop.prices.find((p) => p.colorMode === c && p.sides === s)?.pricePerPagePaisa;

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
