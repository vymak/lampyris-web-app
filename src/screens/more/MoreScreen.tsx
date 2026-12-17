/*
 * "Více" (Android: ui/more/MoreScreen.kt): the connection header and three sections of links. AI rows are left out
 * (the web has no AI features); the web adds the CSV export (on Android a menu action of the transaction list).
 */
import { Link, useNavigate } from 'react-router';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { useSettings } from '@/data/settings';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Card, CircleIcon, HeroCard } from '@/ui/components/Cards';
import { Screen } from '@/ui/components/Screen';
import { connectionHeaderText } from './moreHeader';

interface MoreEntry {
  key: string;
  icon: IconName;
  title: string;
  description: string;
  to: string;
}

/** Tonal icon colours of a section, so the three sections are easy to tell apart. */
type GroupTone = 'secondary' | 'tertiary' | 'neutral';

const TONES: Record<GroupTone, { background: string; color: string }> = {
  secondary: { background: 'var(--secondary-container)', color: 'var(--on-secondary-container)' },
  tertiary: { background: 'var(--tertiary-container)', color: 'var(--on-tertiary-container)' },
  neutral: { background: 'var(--surface-container-highest)', color: 'var(--on-surface-variant)' },
};

export default function MoreScreen() {
  const classification: MoreEntry[] = [
    { key: 'insights', icon: 'QueryStats', title: t('more_insights'), description: t('more_insights_description'), to: paths.insights() },
    { key: 'monthly', icon: 'BarChart', title: t('web_months_title'), description: t('web_months_description'), to: paths.monthly() },
    { key: 'cash_flow', icon: 'Waves', title: t('common_cash_flow'), description: t('more_cash_flow_description'), to: paths.cashFlow() },
    { key: 'spending_calendar', icon: 'CalendarMonth', title: t('spending_calendar_title'), description: t('spending_calendar_more_description'), to: paths.spendingCalendar() },
    { key: 'categories', icon: 'Category', title: t('common_categories'), description: t('more_categories_description'), to: paths.categories() },
    { key: 'tags', icon: 'Sell', title: t('common_tags'), description: t('more_tags_description'), to: paths.tags() },
    { key: 'groups', icon: 'Workspaces', title: t('more_object_groups'), description: t('more_object_groups_description'), to: paths.objectGroups() },
  ];
  const planning: MoreEntry[] = [
    { key: 'budget_plan', icon: 'EditCalendar', title: t('web_plan_title'), description: t('web_plan_description'), to: paths.budgetPlan() },
    { key: 'piggy', icon: 'Savings', title: t('common_piggy_banks'), description: t('more_piggy_banks_description'), to: paths.piggyBanks() },
    { key: 'subscriptions', icon: 'EventRepeat', title: t('more_subscriptions'), description: t('more_subscriptions_description'), to: paths.subscriptions() },
    { key: 'templates', icon: 'Bookmarks', title: t('templates_title'), description: t('templates_more_description'), to: paths.templates() },
    { key: 'recurrences', icon: 'Autorenew', title: t('more_recurrences'), description: t('more_recurrences_description'), to: paths.recurrences() },
    { key: 'rules', icon: 'AutoFixHigh', title: t('more_rules'), description: t('more_rules_description'), to: paths.rules() },
  ];
  const app: MoreEntry[] = [
    { key: 'import', icon: 'UploadFile', title: t('web_import_more_title'), description: t('web_import_more_description'), to: paths.import() },
    { key: 'receipts', icon: 'ReceiptLong', title: t('web_receipts_more_title'), description: t('web_receipts_more_description'), to: paths.receipts() },
    { key: 'export', icon: 'FileDownload', title: t('web_more_export'), description: t('web_more_export_description'), to: paths.export() },
    { key: 'settings', icon: 'Settings', title: t('common_settings'), description: t('more_settings_description'), to: paths.settings() },
    { key: 'about', icon: 'Info', title: t('more_about'), description: t('more_about_description'), to: paths.about() },
  ];

  return (
    <Screen title={t('common_more')}>
      <div className="stack gap-24" style={{ paddingTop: 8, paddingBottom: 24 }}>
        <ConnectionHeader />
        <MoreSection title={t('more_section_classification')} entries={classification} tone="secondary" />
        <MoreSection title={t('more_section_planning')} entries={planning} tone="tertiary" />
        <MoreSection title={t('more_section_app')} entries={app} tone="neutral" />
      </div>
    </Screen>
  );
}

/** Where the app is connected: the server (address, version, user) or demo data. Opens Settings. */
function ConnectionHeader() {
  const source = useData();
  const settings = useSettings();
  const navigate = useNavigate();
  const demo = source.mode === 'demo';
  // Optional decoration only: without /about the header keeps showing the server address.
  const info = useLoad((s) => (s.mode === 'server' ? s.firefly.serverInfo().catch(() => null) : Promise.resolve(null)), []);
  const { title, subtitle } = connectionHeaderText({
    demo,
    serverUrl: settings.serverUrl,
    serverVersion: info.data?.version ?? null,
    userEmail: info.data?.userEmail ?? null,
  });
  return (
    <HeroCard onClick={() => navigate(paths.settings())}>
      <div className="row gap-16" style={{ margin: '-6px -4px' }}>
        <CircleIcon icon={demo ? 'Science' : 'Dns'} size={48} background="color-mix(in srgb, var(--surface) 70%, transparent)" color="var(--primary)" />
        <div className="grow stack" style={{ minWidth: 0 }}>
          <span className="title-medium ellipsis">{title}</span>
          {subtitle ? <span className="body-medium clamp-2">{subtitle}</span> : null}
        </div>
        <Icon icon="KeyboardArrowRight" />
      </div>
    </HeroCard>
  );
}

function MoreSection({ title, entries, tone }: { title: string; entries: MoreEntry[]; tone: GroupTone }) {
  const colors = TONES[tone];
  return (
    <section>
      <h2 className="title-small c-primary" style={{ margin: '0 16px 8px' }}>
        {title}
      </h2>
      <Card padding="none" style={{ overflow: 'hidden' }}>
        <div className="stack" style={{ padding: '4px 0' }}>
          {entries.map((entry) => (
            <Link key={entry.key} to={entry.to} className="lp-list-item plain" style={{ borderRadius: 0 }}>
              <CircleIcon icon={entry.icon} size={40} background={colors.background} color={colors.color} />
              <span className="lp-list-item-text">
                <span className="lp-list-item-headline">{entry.title}</span>
                <span className="lp-list-item-supporting">{entry.description}</span>
              </span>
              <Icon icon="KeyboardArrowRight" style={{ color: 'var(--on-surface-variant)' }} />
            </Link>
          ))}
        </div>
      </Card>
    </section>
  );
}
