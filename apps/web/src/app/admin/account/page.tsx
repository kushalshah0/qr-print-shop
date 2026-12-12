import { Suspense } from 'react';
import { AdminAccount } from '@/components/admin/account';

export const metadata = { title: 'Your account' };

export default function AdminAccountPage() {
  return (
    <Suspense>
      <AdminAccount />
    </Suspense>
  );
}
