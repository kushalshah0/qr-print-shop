import { OrderScreen } from '@/components/order/order-screen';

export const metadata = { title: 'Your order', robots: { index: false } };

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; orderId: string }>;
  searchParams: Promise<{ step?: string }>;
}) {
  const { slug, orderId } = await params;
  const { step } = await searchParams;
  return <OrderScreen slug={slug} orderId={orderId} step={step ?? null} />;
}
