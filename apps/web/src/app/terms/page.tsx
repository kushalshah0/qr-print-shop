import type { Metadata } from 'next';
import { PolicyPage } from '@/components/policy-page';
import { t } from '@/i18n';

export const metadata: Metadata = { title: t.policy.terms.title };

export default function Terms() {
  return <PolicyPage policy={t.policy.terms} other={{ href: '/privacy', label: t.policy.privacyLink }} />;
}
