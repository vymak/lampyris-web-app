import { useNavigate } from 'react-router';
import { Screen } from '@/ui/components/Screen';
import { EmptyState } from '@/ui/components/States';
import { Button } from '@/ui/components/Buttons';
import { t } from '@/i18n/i18n';
import { paths } from './paths';

export function NotFoundScreen() {
  const navigate = useNavigate();
  return (
    <Screen title={t('web_not_found_title')} onBack={() => navigate(-1)}>
      <EmptyState icon="SearchOff" title={t('web_not_found_title')} action={<Button variant="tonal" onClick={() => navigate(paths.dashboard())}>{t('web_back_home')}</Button>} />
    </Screen>
  );
}

/** Placeholder for a screen that is not built yet. */
export function ComingSoon({ title }: { title: string }) {
  const navigate = useNavigate();
  return (
    <Screen title={title} onBack={() => navigate(-1)}>
      <EmptyState icon="HourglassTop" title={title} message={t('web_coming_soon')} />
    </Screen>
  );
}
