/*
 * Piggy banks ("Pokladničky", Android: ui/piggybanks/PiggyBanksScreen.kt + PiggyBanksViewModel.kt): a summary of the
 * savings, the piggy banks grouped by their object group and a sheet to add or withdraw money. The FAB creates a new
 * piggy bank; the edit button of a card opens its editor. On desktop (web only) a click on a card opens its read-only
 * detail in the pane beside the list (MasterDetail), the edit button its editor; adding and withdrawing money stay
 * dialogs.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import type { PiggyBank } from '@/domain/models';
import { today as todayDate } from '@/lib/dates';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { Button, Fab } from '@/ui/components/Buttons';
import { SectionHeader } from '@/ui/components/Cards';
import { useMasterDetail, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { PiggyBankCard, PiggyBanksSummaryCard } from './PiggyBankCards';
import { buildPiggyBanksData } from './piggyBanks';
import { usePiggyAmountSheet } from './usePiggyAmountSheet';

export default function PiggyBanksScreen() {
  const navigate = useNavigate();
  const split = !!useMasterDetail()?.split;
  const selected = useSelectedDetail();
  const loaded = useLoad(async (s) => {
    // The primary currency only decides which currency the summary shows, so a failure is not fatal.
    const [primary, piggyBanks] = await Promise.all([s.firefly.primaryCurrency().catch(() => null), s.firefly.piggyBanks()]);
    return { primary, piggyBanks };
  }, []);

  // The result of a change, shown until the reload after it arrives.
  const [patched, setPatched] = useState<Record<string, PiggyBank>>({});
  useEffect(() => setPatched({}), [loaded.data]);

  const today = todayDate();
  const data = useMemo(() => {
    if (!loaded.data) return null;
    const list = loaded.data.piggyBanks.map((p) => patched[p.id] ?? p);
    return buildPiggyBanksData(list, loaded.data.primary, today);
  }, [loaded.data, patched, today]);

  const amountSheet = usePiggyAmountSheet(data?.piggyBanks, {
    onUpdated: (updated) => setPatched((p) => ({ ...p, [updated.id]: updated })),
    onRejected: () => loaded.reload(true),
  });

  const showHeaders = data?.sections.some((s) => s.title !== null) ?? false;

  return (
    <Screen title={t('common_piggy_banks')} onBack={() => navigate(-1)} fab={<Fab label={t('piggy_add_new')} to={paths.newPiggyBank()} />}>
      {loaded.state.status === 'loading' ? (
        <div className="stack gap-12" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          <Skeleton height={184} radius={28} />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={200} radius={16} />
          ))}
        </div>
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : data && data.piggyBanks.length === 0 ? (
        <EmptyState
          icon="Savings"
          title={t('piggy_empty_title')}
          message={t('piggy_empty_message')}
          action={
            <Button variant="tonal" icon="Add" onClick={() => navigate(paths.newPiggyBank())}>
              {t('piggy_add_new')}
            </Button>
          }
        />
      ) : data ? (
        <div className="stack gap-12" style={{ paddingTop: 8, paddingBottom: 96 }}>
          {data.summary ? <PiggyBanksSummaryCard summary={data.summary} /> : null}
          {data.sections.map((section) => (
            <section key={section.title ?? '\u0000'} className="stack gap-12">
              {showHeaders ? (
                <div style={{ padding: '8px 4px 0' }}>
                  <SectionHeader title={section.title ?? t('piggy_ungrouped')} />
                </div>
              ) : null}
              {section.items.map((item) => (
                <PiggyBankCard
                  key={item.piggyBank.id}
                  item={item}
                  today={data.today}
                  onAdd={() => amountSheet.open(item.piggyBank.id, 'add')}
                  onWithdraw={() => amountSheet.open(item.piggyBank.id, 'withdraw')}
                  onEdit={() => navigate(paths.editPiggyBank(item.piggyBank.id))}
                  onOpen={split ? () => navigate(paths.piggyBank(item.piggyBank.id)) : undefined}
                  selected={item.piggyBank.id === selected}
                />
              ))}
            </section>
          ))}
        </div>
      ) : null}

      {amountSheet.sheet}
    </Screen>
  );
}
