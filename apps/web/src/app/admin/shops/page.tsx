import { Suspense } from 'react';
import { AdminShops } from '@/components/admin/shops';

export const metadata = { title: 'Shops' };

export default function AdminShopsPage() {
  return (
    <Suspense>
      <AdminShops />
    </Suspense>
  );
}
