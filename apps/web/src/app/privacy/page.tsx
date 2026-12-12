import type { Metadata } from 'next';
import { PolicyPage } from '@/components/policy-page';
import { t } from '@/i18n';

export const metadata: Metadata = { title: t.policy.privacy.title };

export default function Privacy() {
  return <PolicyPage policy={t.policy.privacy} other={{ href: '/terms', label: t.policy.termsLink }} />;
}
