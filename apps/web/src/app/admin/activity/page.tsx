import { Suspense } from 'react';
import { AdminActivity } from '@/components/admin/activity';

export const metadata = { title: 'Activity' };

export default function AdminActivityPage() {
  return (
    <Suspense>
      <AdminActivity />
    </Suspense>
  );
}
