/*
 * "Top obchodníci" (Android: ui/dashboard/DashboardTopMerchants.kt): the five largest expense accounts of this month
 * with their share of all merchants' expenses. A row opens its account; "Vše" opens the statistics screen.
 */
import type { LoadState } from '@/app/data';
import type { Currency } from '@/domain/models';
import { t, tp } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { Card, SectionHeader } from '@/ui/components/Cards';
import { MoneyText } from '@/ui/components/Money';
import { SkeletonList } from '@/ui/components/States';
import { currencyLabel, formatShare, opensAccount, type InsightRow } from '@/screens/insights/insightsBreakdown';
import { OmittedCurrenciesNote, SectionContent, SectionError, SectionMessage, ShareBar } from './DashboardCommon';
import type { TopMerchants } from './dashboardMappers';

export function TopMerchantsSection({ state, onOpenAccount, onOpenInsights, onRetry }: {
  state: LoadState<TopMerchants | null>;
  onOpenAccount: (id: string) => void;
  onOpenInsights: () => void;
  onRetry: () => void;
}) {
  return (
    <section className="dash-section">
      <SectionHeader title={t('dashboard_top_merchants_title')} actionLabel={t('common_all')} onAction={onOpenInsights} />
      <Card padding="none" className="dash-card dash-list-card">
        <SectionContent
          state={state}
          onRetry={onRetry}
          loading={<SkeletonList rows={3} />}
          error={(e) => (
            <div style={{ padding: 16 }}>
              <SectionError error={e} onRetry={onRetry} />
            </div>
          )}
        >
          {(data) =>
            data === null ? (
              <div style={{ padding: '8px 16px' }}>
                <SectionMessage icon="Storefront" text={t('dashboard_top_merchants_empty')} />
              </div>
            ) : (
              <div className="stack">
                {data.rows.map((row, index) => (
                  <TopMerchantRow
                    key={row.id ?? `n${index}`}
                    rank={index + 1}
                    row={row}
                    currency={data.currency}
                    onClick={opensAccount(row, 'MERCHANTS') ? () => onOpenAccount(row.id!) : undefined}
                  />
                ))}
                {data.more > 0 ? <div className="dash-more">{tp('dashboard_top_merchants_more', data.more)}</div> : null}
                {data.omittedCurrencies.length > 0 ? (
                  <div style={{ padding: '0 16px 8px' }}>
                    <OmittedCurrenciesNote currencyCode={currencyLabel(data.currency)} />
                  </div>
                ) : null}
              </div>
            )
          }
        </SectionContent>
      </Card>
    </section>
  );
}

/** Rank badge, name and amount, and a bar of the share of all merchants with the percentage. */
function TopMerchantRow({ rank, row, currency, onClick }: { rank: number; row: InsightRow; currency: Currency; onClick?: () => void }) {
  const name = row.kind === 'CASH' ? t('insights_cash_account') : row.name.trim() ? row.name : t('common_unknown');
  const content = (
    <>
      {/* The rank in a tonal circle (a wallet for the cash account); decorative, the order is read from the list. */}
      <span className="dash-rank" aria-hidden>
        {row.kind === 'CASH' ? <Icon icon="Payments" size={20} /> : rank}
      </span>
      <span className="lp-list-item-text">
        <span className="row gap-12">
          <span className="grow lp-list-item-headline">{name}</span>
          <MoneyText amount={row.amount} currency={currency} className="amount-list" />
        </span>
        <span className="row gap-12" style={{ marginTop: 6 }}>
          <span className="grow">
            <ShareBar share={row.share} />
          </span>
          <span className="label-medium on-surface-variant tnum" style={{ minWidth: 40, textAlign: 'right' }}>{formatShare(row.share)}</span>
        </span>
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className="lp-list-item dash-row" onClick={onClick} title={t('common_open_detail')}>
      {content}
    </button>
  ) : (
    <div className="lp-list-item dash-row">{content}</div>
  );
}
