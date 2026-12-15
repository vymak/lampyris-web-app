/*
 * Detail of one object group (Android: ui/groups/ObjectGroupDetailScreen.kt): its members as sections Accounts,
 * Categories, Piggy banks and Subscriptions. Accounts and categories open their detail. The top bar renames the group
 * (dialog; on desktop the rename screen in the pane) or deletes it (after a confirmation; members stay, only without
 * a group).
 */
import { useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Account, Category, ObjectGroup, ObjectGroupMembers, PiggyBank, Subscription } from '@/domain/models';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { FireflyError } from '@/domain/errors';
import { t, tp } from '@/i18n/i18n';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/components/Buttons';
import { CircleIcon, SectionHeader } from '@/ui/components/Cards';
import { ConfirmDialog } from '@/ui/components/Dialogs';
import { MoneyText, useMoneyString } from '@/ui/components/Money';
import { useMasterDetail, usePaneExit } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton, SkeletonList } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { accountIconOf, accountSubtitle, repeatFrequencyLabel } from '@/ui/components/labels';
import { GROUP_GAP, UpdatingIndicator, groupedRadius } from '@/screens/categories/CategoryParts';
import { GroupRenameDialog } from './GroupRenameDialog';
import { firstNonBlankLine, memberCount } from './groupsLogic';

interface GroupDetail {
  group: ObjectGroup;
  members: ObjectGroupMembers;
  /** Titles of the other groups (to check a rename locally). */
  otherTitles: string[];
}

export default function ObjectGroupDetailScreen() {
  const { groupId = '' } = useParams();
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const [renaming, setRenaming] = useState(false);
  const split = !!useMasterDetail()?.split;
  const exit = usePaneExit();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState(false);

  const loaded = useLoad<GroupDetail>(async (s) => {
    const [all, members] = await Promise.all([s.management.objectGroups(), s.management.objectGroupMembers(groupId)]);
    const group = all.find((g) => g.id === groupId);
    if (!group) throw FireflyError.notFound(`object group ${groupId}`);
    return { group, members, otherTitles: all.filter((g) => g.id !== groupId).map((g) => g.title) };
  }, [groupId]);
  const detail = loaded.data;

  /**
   * Deletes the group after the user confirmed it. The repository detaches every member first, so the members stay,
   * only without a group. On failure some members may already be detached; the detail reloads to show what is left.
   */
  const remove = async () => {
    if (deleting || deleted || !detail) return;
    setDeleting(true);
    try {
      await source.management.deleteObjectGroup(groupId);
      setDeleted(true);
      exit.deleted(paths.objectGroups());
      // Android shows it on the list it returns to (GroupsEvent.Deleted); the snackbar host survives the navigation.
      snackbar.show(t('groups_deleted'));
    } catch (e) {
      setDeleting(false);
      snackbar.show(t('groups_delete_failed', errorMessage(e)));
      loaded.reload(true);
    }
  };

  const enabled = !!detail && !deleting;
  return (
    <Screen
      title={detail?.group.title ?? t('groups_detail_title')}
      onBack={deleting ? undefined : () => navigate(-1)}
      actions={
        <>
          <IconButton
            icon="DriveFileRenameOutline"
            label={t('groups_rename')}
            tone="on-surface"
            disabled={!enabled}
            onClick={() => (split ? navigate(paths.editObjectGroup(groupId), { state: { fromDetail: true } }) : setRenaming(true))}
          />
          <IconButton icon="DeleteOutline" label={t('groups_delete')} tone="on-surface" disabled={!enabled} onClick={() => setConfirmDelete(true)} />
        </>
      }
    >
      <UpdatingIndicator visible={deleting} />
      {loaded.state.status === 'loading' ? (
        <div style={{ paddingTop: 8 }}>
          <Skeleton height={96} radius={28} />
          <div style={{ height: 24 }} />
          <SkeletonList rows={5} />
        </div>
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : detail ? (
        <GroupDetailList
          detail={detail}
          dimmed={deleting}
          onOpenAccount={(id) => navigate(paths.account(id))}
          onOpenCategory={(id) => navigate(paths.category(id))}
        />
      ) : null}

      {renaming && detail ? (
        <GroupRenameDialog
          group={detail.group}
          otherTitles={detail.otherTitles}
          onDismiss={() => setRenaming(false)}
          onRenamed={(updated) => {
            setRenaming(false);
            snackbar.show(t('groups_renamed', updated.title));
          }}
        />
      ) : null}

      {confirmDelete && detail ? (
        <ConfirmDialog
          title={t('groups_delete_title')}
          text={memberCount(detail.members) === 0 ? t('groups_delete_text_empty', detail.group.title) : t('groups_delete_text', detail.group.title, memberCount(detail.members))}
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

function GroupDetailList({ detail, dimmed, onOpenAccount, onOpenCategory }: { detail: GroupDetail; dimmed: boolean; onOpenAccount: (id: string) => void; onOpenCategory: (id: string) => void }) {
  const { members } = detail;
  const count = memberCount(members);
  return (
    <div style={{ paddingTop: 8, paddingBottom: 24, opacity: dimmed ? 0.5 : 1, transition: 'opacity 0.2s' }}>
      <GroupHeaderCard group={detail.group} memberCount={count} />
      {count === 0 ? (
        <div style={{ paddingTop: 16 }}>
          <EmptyState icon="Workspaces" title={t('groups_detail_empty_title')} message={t('groups_detail_empty_message')} />
        </div>
      ) : null}
      <MemberSection title={t('common_accounts')} items={members.accounts} row={(a: Account, style) => <AccountMemberRow key={a.id} account={a} style={style} onClick={() => onOpenAccount(a.id)} />} />
      <MemberSection title={t('common_categories')} items={members.categories} row={(c: Category, style) => <CategoryMemberRow key={c.id} category={c} style={style} onClick={() => onOpenCategory(c.id)} />} />
      <MemberSection title={t('common_piggy_banks')} items={members.piggyBanks} row={(p: PiggyBank, style) => <PiggyBankMemberRow key={p.id} piggyBank={p} style={style} />} />
      <MemberSection title={t('groups_section_subscriptions')} items={members.subscriptions} row={(s: Subscription, style) => <SubscriptionMemberRow key={s.id} subscription={s} style={style} />} />
    </div>
  );
}

/** A titled section of grouped rows; nothing when [items] is empty. */
function MemberSection<T>({ title, items, row }: { title: string; items: T[]; row: (item: T, style: React.CSSProperties) => ReactNode }) {
  if (items.length === 0) return null;
  return (
    <section>
      <div className="mt-16"><SectionHeader title={`${title} (${items.length})`} /></div>
      <div className="stack" style={{ gap: GROUP_GAP }}>
        {items.map((item, i) => row(item, groupedRadius(i, items.length)))}
      </div>
    </section>
  );
}

function GroupHeaderCard({ group, memberCount: count }: { group: ObjectGroup; memberCount: number }) {
  return (
    <div className="lp-card" style={{ borderRadius: 'var(--shape-xl)', padding: 20 }}>
      <div className="row gap-16">
        <CircleIcon icon="Workspaces" size={56} background="var(--primary-container)" color="var(--on-primary-container)" />
        <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="title-large" style={{ overflowWrap: 'anywhere' }}>{group.title}</span>
          <span className="body-medium on-surface-variant">{`${tp('common_items_count', count)} · ${t('groups_position_description', group.order)}`}</span>
        </div>
      </div>
    </div>
  );
}

/** Common row layout of a member: leading icon, title and supporting text, optional trailing content. */
function MemberRow({ style, onClick, leading, title, supporting, dimmed, trailing }: { style: React.CSSProperties; onClick?: () => void; leading: ReactNode; title: string; supporting: string | null; dimmed?: boolean; trailing?: ReactNode }) {
  const content = (
    <>
      <span className="row gap-16 grow" style={{ opacity: dimmed ? 0.6 : 1, minWidth: 0 }}>
        {leading}
        <span className="lp-list-item-text">
          <span className="lp-list-item-headline">{title}</span>
          {supporting?.trim() ? <span className="lp-list-item-supporting">{supporting}</span> : null}
        </span>
        {trailing ?? null}
      </span>
      {onClick ? <Icon icon="ChevronRight" style={{ color: 'var(--on-surface-variant)' }} /> : null}
    </>
  );
  const rowStyle: React.CSSProperties = { ...style, padding: `12px ${onClick ? 12 : 20}px 12px 16px`, gap: 12 };
  return onClick ? (
    <button type="button" className="lp-list-item" style={rowStyle} onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="lp-list-item" style={rowStyle}>
      {content}
    </div>
  );
}

function AccountMemberRow({ account, style, onClick }: { account: Account; style: React.CSSProperties; onClick: () => void }) {
  const liability = account.type === 'LIABILITY';
  const subtitle = account.active ? accountSubtitle(account) : `${accountSubtitle(account)} · ${t('common_inactive')}`;
  return (
    <MemberRow
      style={style}
      onClick={onClick}
      leading={
        <CircleIcon
          icon={accountIconOf(account)}
          background={liability ? 'var(--tertiary-container)' : 'var(--secondary-container)'}
          color={liability ? 'var(--on-tertiary-container)' : 'var(--on-secondary-container)'}
        />
      }
      title={account.name}
      supporting={subtitle}
      dimmed={!account.active}
      trailing={<MoneyText amount={account.balance} currency={account.currency} className="amount-list" />}
    />
  );
}

function CategoryMemberRow({ category, style, onClick }: { category: Category; style: React.CSSProperties; onClick: () => void }) {
  return <MemberRow style={style} onClick={onClick} leading={<CircleIcon icon="Category" />} title={category.name} supporting={firstNonBlankLine(category.notes)} />;
}

function PiggyBankMemberRow({ piggyBank, style }: { piggyBank: PiggyBank; style: React.CSSProperties }) {
  const money = useMoneyString();
  const current = money(piggyBank.currentAmount, piggyBank.currency);
  const target = piggyBank.targetAmount && piggyBank.targetAmount.gt(0) ? piggyBank.targetAmount : null;
  return (
    <MemberRow
      style={style}
      leading={<CircleIcon icon="Savings" />}
      title={piggyBank.name}
      supporting={target ? t('groups_piggy_progress', current, money(target, piggyBank.currency)) : t('groups_piggy_saved', current)}
      dimmed={!piggyBank.active}
    />
  );
}

function SubscriptionMemberRow({ subscription, style }: { subscription: Subscription; style: React.CSSProperties }) {
  const money = useMoneyString();
  const frequency = repeatFrequencyLabel(subscription.repeatFrequency);
  const fixed = subscription.amountMin.eq(subscription.amountMax);
  return (
    <MemberRow
      style={style}
      leading={<CircleIcon icon="EventRepeat" />}
      title={subscription.name}
      supporting={subscription.active ? frequency : `${frequency} · ${t('common_inactive')}`}
      dimmed={!subscription.active}
      trailing={
        fixed ? (
          <MoneyText amount={subscription.amountMax} currency={subscription.currency} className="amount-list" />
        ) : (
          <span className="amount-list tnum" style={{ whiteSpace: 'nowrap' }}>
            {t('groups_amount_range', money(subscription.amountMin, subscription.currency), money(subscription.amountMax, subscription.currency))}
          </span>
        )
      }
    />
  );
}
