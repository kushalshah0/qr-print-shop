import { AdminShopDetail } from '@/components/admin/shop-detail';

export const metadata = { title: 'Shop' };

export default async function AdminShopPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminShopDetail id={id} />;
}
