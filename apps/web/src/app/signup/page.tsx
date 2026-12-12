import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { PolicyLinks } from '@/components/policy-page';
import { SignupForm } from '@/components/signup-form';

export const metadata: Metadata = { title: 'Sign up your print shop' };

export default async function SignupPage() {
  // The site's own address, for the "Customers reach you at …" preview.
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return (
    <>
      <SignupForm siteUrl={`${proto}://${host}`} />
      <div className="mx-auto max-w-xl px-4">
        <PolicyLinks />
      </div>
    </>
  );
}
