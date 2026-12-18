/*
 * Read-only detail of one piggy bank (web only: on Android its card in the list holds everything). Progress towards
 * the target, what is left, the dates with the monthly amount needed, the linked accounts with their saved amounts
 * (each opens the account), group and notes. Money is added and withdrawn with the same sheet as on the list; the top
 * bar edits (the editor returns here) or deletes after a confirmation. On desktop it opens in the pane beside the list
 * when a card is selected; narrower it is a page of its own (the command palette links to it).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { PiggyBank } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { today as todayDate } from '@/lib/dates';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { formatDate, formatRelativeDays } from '@/format/date';
import { formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/components/Buttons';
import { Badge, Card, SectionHeader } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { ProgressIndicator, REACHED_COLOR } from './PiggyBankCards';
import { type PiggyBankUi, toUi } from './piggyBanks';
import { deletePiggyBankText } from './piggyBankTexts';
import { usePiggyAmountSheet } from './usePiggyAmountSheet';

export default function PiggyBankDetailScreen() {
  const { piggyBankId = '' } = useParams();
  // Another piggy bank (the next card picked beside the list) starts with a fresh state.
  return <PiggyBankDetail key={piggyBankId} piggyBankId={piggyBankId} />;
}

function PiggyBankDetail({ piggyBankId }: { piggyBankId: string }) {
  const navigate = useNavigate();
  const exit = usePaneExit();
  const source = useData();
  const snackbar = useSnackbar();
  const money = useMoneyString();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  const loaded = useLoad(
    async (s) => {
      const piggyBank = (await s.firefly.piggyBanks()).find((p) => p.id === piggyBankId);
      if (!piggyBank) throw FireflyError.notFound(`piggy bank ${piggyBankId}`);
      return piggyBank;
    },
    [piggyBankId],
    // After its own delete a reload would only answer "not found".
    { skipReload: () => deletingRef.current },
  );

  // The result of a change, shown until the reload after it arrives.
  const [patched, setPatched] = useState<PiggyBank | null>(null);
  useEffect(() => setPatched(null), [loaded.data]);
  const piggy = patched ?? loaded.data ?? null;

  const amountSheet = usePiggyAmountSheet(piggy ? [piggy] : null, {
    onUpdated: setPatched,
    onRejected: () => loaded.reload(true),
  });

  const remove = async () => {
    if (deletingRef.current || !piggy) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await source.management.deletePiggyBank(piggy.id);
      // Beside the list (desktop) the pane clears.
      exit.deleted(paths.piggyBanks());
    } catch (e) {
      deletingRef.current = false;
      setDeleting(false);
      snackbar.show(errorMessage(e));
    }
  };

  const enabled = !!piggy && !deleting;
  const today = todayDate();
  return (
    <Screen
      title={piggy?.name ?? t('web_piggy_detail_title')}
      onBack={deleting ? undefined : () => exit.close(paths.piggyBanks())}
      actions={
        <>
          <IconButton
            icon="Edit"
            label={t('common_edit')}
            tone="on-surface"
            disabled={!enabled}
            onClick={() => navigate(paths.editPiggyBank(piggyBankId), { state: { fromDetail: true } })}
          />
          <IconButton icon="DeleteOutline" label={t('piggy_editor_delete')} tone="on-surface" disabled={!enabled} onClick={() => setConfirmDelete(true)} />
        </>
      }
    >
      {loaded.state.status === 'loading' && !piggy ? (
        <div className="stack gap-16" aria-busy="true" aria-label={t('common_loading')} style={{ paddingTop: 8 }}>
          <Skeleton height={200} radius={28} />
          <Skeleton height={240} radius={16} />
          <Skeleton height={140} radius={16} />
        </div>
      ) : loaded.state.status === 'error' && !piggy ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : piggy ? (
        <div className="stack gap-16" style={{ paddingTop: 8, paddingBottom: 32, opacity: deleting ? 0.5 : 1, transition: 'opacity 0.2s' }}>
          <PiggyDetailContent
            item={toUi(piggy, today)}
            today={today}
            onAdd={() => amountSheet.open(piggy.id, 'add')}
            onWithdraw={() => amountSheet.open(piggy.id, 'withdraw')}
            disabled={deleting}
          />
        </div>
      ) : null}

      {amountSheet.sheet}

      {confirmDelete && piggy ? (
        <ConfirmDialog
          title={t('piggy_editor_delete_title')}
          text={deletePiggyBankText(piggy.name, piggy.currentAmount, piggy.currency, money)}
          confirmLabel={t('common_delete')}
          destructive
          icon="DeleteOutline"
          onConfirm={() => {
            setConfirmDelete(false);
            void remove();
          }}
          onDismiss={() => setConfirmDelete(false)}
        />
      ) : null}
    </Screen>
  );
}

function PiggyDetailContent({ item, today, onAdd, onWithdraw, disabled }: { item: PiggyBankUi; today: string; onAdd: () => void; onWithdraw: () => void; disabled: boolean }) {
  const piggy = item.piggyBank;
  const currency = piggy.currency;
  const target = piggy.targetAmount && piggy.targetAmount.gt(0) ? piggy.targetAmount : null;
  const variant = 'var(--on-surface-variant)';
  const notes = piggy.notes?.trim() ? piggy.notes : null;
  const group = piggy.groupTitle?.trim() || null;

  const goal: ReactNode[] = [];
  if (target) goal.push(<Fact key="target" icon="Flag" label={t('piggy_editor_target_amount')} value={<MoneyText amount={target} currency={currency} />} />);
  if (item.leftToSave) goal.push(<Fact key="left" icon="Savings" label={t('web_piggy_left')} value={<MoneyText amount={item.leftToSave} currency={currency} />} />);
  if (item.percent !== null) goal.push(<Fact key="percent" icon="Percent" label={t('web_piggy_progress')} value={formatPercent(item.percent)} />);
  if (piggy.startDate) goal.push(<Fact key="start" icon="CalendarMonth" label={t('piggy_editor_start_date')} value={formatDate(piggy.startDate)} />);
  if (piggy.targetDate) {
    goal.push(
      <Fact
        key="date"
        icon="Event"
        label={t('piggy_editor_target_date')}
        value={`${formatDate(piggy.targetDate)} · ${formatRelativeDays(piggy.targetDate, today)}`}
        color={item.targetDatePassed ? 'var(--warning)' : undefined}
      />,
    );
  }
  if (item.monthlyNeeded) goal.push(<Fact key="monthly" icon="TrendingUp" label={t('web_piggy_monthly')} value={<MoneyText amount={item.monthlyNeeded} currency={currency} />} />);

  return (
    <>
      <Card xl padding="large">
        <div className="row" style={{ gap: 20 }}>
          <ProgressIndicator item={item} size={88} />
          <div className="grow stack" style={{ minWidth: 0, gap: 4 }}>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <span className="title-large" style={{ overflowWrap: 'anywhere' }}>{piggy.name}</span>
              {!piggy.active ? <Badge>{t('common_inactive')}</Badge> : null}
            </div>
            <div className="label-large" style={{ color: variant }}>{t('piggy_editor_section_saved')}</div>
            <div>
              <MoneyText amount={piggy.currentAmount} currency={currency} className="amount-large" color={item.reached ? REACHED_COLOR : undefined} />
              {target ? (
                <>
                  <span className="body-medium" style={{ color: variant }}> {t('piggy_amount_of')} </span>
                  <MoneyText amount={target} currency={currency} className="amount-small" color={variant} />
                </>
              ) : null}
            </div>
            {!target ? <div className="body-small" style={{ color: variant }}>{t('piggy_no_target')}</div> : null}
            {item.reached ? (
              <div className="row label-large" style={{ gap: 6, color: REACHED_COLOR }}>
                <Icon icon="Celebration" size={16} />
                {t('piggy_goal_reached')}
              </div>
            ) : null}
          </div>
        </div>
        {item.canAdd || item.canWithdraw ? (
          <div className="row gap-8" style={{ justifyContent: 'flex-end', marginTop: 20 }}>
            {item.canWithdraw ? (
              <Button variant="outlined" icon="Remove" disabled={disabled} onClick={onWithdraw} aria-label={t('piggy_withdraw_description', piggy.name)}>
                {t('piggy_withdraw')}
              </Button>
            ) : null}
            {item.canAdd ? (
              <Button variant="tonal" icon="Add" disabled={disabled} onClick={onAdd} aria-label={t('piggy_add_description', piggy.name)}>
                {t('common_add')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card>

      {goal.length ? (
        <section>
          <SectionHeader title={t('piggy_editor_section_goal')} />
          <div className="lp-list">{goal}</div>
        </section>
      ) : null}

      <section>
        <SectionHeader title={t('common_accounts')} />
        {piggy.accounts.length === 0 ? (
          <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '8px 4px' }}>
            {t('web_piggy_no_accounts')}
          </p>
        ) : (
          <div className="lp-list">
            {piggy.accounts.map((account) => (
              <Link key={account.accountId} to={paths.account(account.accountId)} className="lp-list-item">
                <Icon icon="AccountBalance" style={{ color: variant }} />
                <span className="lp-list-item-text">
                  <span className="lp-list-item-headline">{account.accountName}</span>
                </span>
                <span className="lp-list-item-trailing">
                  <MoneyText amount={account.currentAmount} currency={currency} className="amount-list" />
                </span>
                <Icon icon="ChevronRight" style={{ color: variant }} />
              </Link>
            ))}
          </div>
        )}
      </section>

      {group || notes ? (
        <section>
          <SectionHeader title={t('accounts_detail_info')} />
          <div className="lp-list">
            {group ? <Fact icon="Workspaces" label={t('categories_detail_group')} value={group} /> : null}
            {notes ? <Fact icon="Notes" label={t('common_notes')} value={notes} multiline /> : null}
          </div>
        </section>
      ) : null}
    </>
  );
}

/** A label above its value in a list row, with a leading icon. */
function Fact({ icon, label, value, color, multiline }: { icon: IconName; label: string; value: ReactNode; color?: string; multiline?: boolean }) {
  return (
    <div className="lp-list-item" style={multiline ? { alignItems: 'flex-start' } : undefined}>
      <Icon icon={icon} style={{ color: color ?? 'var(--on-surface-variant)', marginTop: multiline ? 2 : undefined }} />
      <span className="lp-list-item-text">
        <span className="lp-list-item-overline">{label}</span>
        <span className="body-large" style={{ color, whiteSpace: multiline ? 'pre-line' : undefined, overflowWrap: 'anywhere' }}>
          {value}
        </span>
      </span>
    </div>
  );
}
