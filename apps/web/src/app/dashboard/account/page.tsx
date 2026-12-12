import { Suspense } from 'react';
import { Account } from '@/components/dashboard/account';

export const metadata = { title: 'Account · Shop dashboard', robots: { index: false } };

export default function AccountPage() {
  // useSearchParams (?first=1) needs a Suspense boundary.
  return (
    <Suspense>
      <Account />
    </Suspense>
  );
}
