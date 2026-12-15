/*
 * Piggy banks ("Pokladničky", Android: ui/piggybanks/PiggyBanksScreen.kt + PiggyBanksViewModel.kt): a summary of the
 * savings, the piggy banks grouped by their object group and a sheet to add or withdraw money. The FAB creates a new
 * piggy bank; the edit button of a card opens its editor. On desktop (web only) the editor opens in the pane beside the
 * list (MasterDetail), also by a click on the card; adding and withdrawing money stay dialogs.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { PiggyBank } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import type { Big } from '@/lib/decimal';
import { today as todayDate } from '@/lib/dates';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import { Button, Fab } from '@/ui/components/Buttons';
import { SectionHeader } from '@/ui/components/Cards';
import { useMoneyString } from '@/ui/components/Money';
import { useMasterDetail, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { PiggyBankAmountSheet } from './PiggyBankAmountSheet';
import { PiggyBankCard, PiggyBanksSummaryCard } from './PiggyBankCards';
import { type PiggyAmountMode, buildPiggyBanksData } from './piggyBanks';

/** The open add/withdraw sheet. [session] distinguishes reopened sheets. */
interface SheetState {
  piggyBankId: string;
  mode: PiggyAmountMode;
  session: number;
  saving: boolean;
  error: unknown;
  /**
   * Per account, the saved amount the first submit of this sheet started from. A retry after an error sends the same
   * starting point, so a change whose answer was lost is not applied twice.
   */
  baseAmounts: Record<string, Big>;
}

export default function PiggyBanksScreen() {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const money = useMoneyString();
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

  const [sheet, setSheetState] = useState<SheetState | null>(null);
  const sheetRef = useRef<SheetState | null>(null);
  const setSheet = (next: SheetState | null) => {
    sheetRef.current = next;
    setSheetState(next);
  };
  const sessions = useRef(0);
  const running = useRef(false);

  const openSheet = (piggyBankId: string, mode: PiggyAmountMode) => {
    // One change at a time: each one is a read-modify-write of the absolute amount.
    if (running.current) return;
    sessions.current++;
    setSheet({ piggyBankId, mode, session: sessions.current, saving: false, error: null, baseAmounts: {} });
  };

  const submit = async (accountId: string, amount: Big) => {
    const open = sheetRef.current;
    if (!open || open.saving || running.current || amount.lte(0)) return;
    const saved = data?.piggyBanks.find((p) => p.id === open.piggyBankId)?.accounts.find((a) => a.accountId === accountId)?.currentAmount ?? null;
    const base = open.baseAmounts[accountId] ?? saved;
    const baseAmounts = base !== null ? { ...open.baseAmounts, [accountId]: base } : open.baseAmounts;
    setSheet({ ...open, saving: true, error: null, baseAmounts });
    running.current = true;
    const delta = open.mode === 'add' ? amount : amount.neg();
    try {
      const updated = await source.firefly.changePiggyBankAmount(open.piggyBankId, accountId, delta, base);
      setPatched((p) => ({ ...p, [updated.id]: updated }));
      if (sheetRef.current?.session === open.session) setSheet(null);
      snackbar.show(t(open.mode === 'add' ? 'piggy_added' : 'piggy_withdrawn', updated.name, money(amount, updated.currency)));
    } catch (e) {
      // A rejected change wrote nothing: the next attempt starts from the reloaded amount. After any other error the
      // change may have been stored, so a retry keeps the same starting point.
      const rejected = e instanceof FireflyError && e.kind === 'validation';
      const current = sheetRef.current;
      if (current?.session === open.session) {
        const bases = { ...baseAmounts };
        if (rejected) delete bases[accountId];
        setSheet({ ...current, saving: false, error: e, baseAmounts: bases });
      } else {
        snackbar.show(errorMessage(e));
      }
      if (rejected) loaded.reload(true);
    } finally {
      running.current = false;
    }
  };

  const sheetPiggy = sheet ? data?.piggyBanks.find((p) => p.id === sheet.piggyBankId) : undefined;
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
                  onAdd={() => openSheet(item.piggyBank.id, 'add')}
                  onWithdraw={() => openSheet(item.piggyBank.id, 'withdraw')}
                  onEdit={() => navigate(paths.editPiggyBank(item.piggyBank.id))}
                  onOpen={split ? () => navigate(paths.editPiggyBank(item.piggyBank.id)) : undefined}
                  selected={item.piggyBank.id === selected}
                />
              ))}
            </section>
          ))}
        </div>
      ) : null}

      {sheet && sheetPiggy ? (
        <PiggyBankAmountSheet
          key={sheet.session}
          piggyBank={sheetPiggy}
          mode={sheet.mode}
          saving={sheet.saving}
          error={sheet.error}
          onDismiss={() => {
            if (!sheetRef.current?.saving) setSheet(null);
          }}
          onSubmit={(accountId, amount) => void submit(accountId, amount)}
          onInputChange={() => {
            const s = sheetRef.current;
            if (s?.error) setSheet({ ...s, error: null });
          }}
        />
      ) : null}
    </Screen>
  );
}
