/*
 * "Skupiny" (Android: ui/groups/ObjectGroupsScreen.kt): the user's object groups in their order. A group is opened,
 * renamed or moved up/down here; new groups appear when an account, category, piggy bank or subscription is saved
 * with a new group title (Firefly III has no direct "create group"), which the info card explains. On desktop (web
 * only) the detail and the rename open in the pane beside the list (MasterDetail).
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ObjectGroup } from '@/domain/models';
import { useData, useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { t, tp } from '@/i18n/i18n';
import { IconButton } from '@/ui/components/Buttons';
import { InfoBanner } from '@/ui/components/Cards';
import { OverflowMenu } from '@/ui/components/Dialogs';
import { useMasterDetail, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { errorMessage } from '@/ui/components/errors';
import { GROUP_GAP, groupedRadius } from '@/screens/categories/CategoryParts';
import { GroupRenameDialog } from './GroupRenameDialog';
import { moveGroup, sortGroups } from './groupsLogic';

export default function ObjectGroupsScreen() {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const loaded = useLoad(async (s) => sortGroups(await s.management.objectGroups()), []);
  const [groups, setGroups] = useState<ObjectGroup[] | null>(null);
  const [reordering, setReordering] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [rename, setRename] = useState<ObjectGroup | null>(null);
  const split = !!useMasterDetail()?.split;
  const selected = useSelectedDetail();

  // A move in flight owns the list until it finishes; otherwise the list follows the loaded data.
  useEffect(() => {
    if (loaded.data && movingId === null) setGroups(loaded.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded.data]);

  /**
   * Moves a group one place up (-1) or down (+1) by giving it the order of its neighbour; the server shifts the groups
   * in between and renumbers them. The rows swap at once and revert when the request fails.
   */
  const move = async (groupId: string, delta: number) => {
    if (!groups || movingId !== null) return;
    const result = moveGroup(groups, groupId, delta);
    if (!result) return;
    const before = groups;
    setGroups(result.swapped);
    setMovingId(groupId);
    try {
      // The emitted change reloads the list with the server's final numbering.
      await source.management.updateObjectGroup(result.group.id, result.group.title, result.newOrder);
      setMovingId(null);
    } catch (e) {
      setGroups(before);
      setMovingId(null);
      snackbar.show(t('groups_move_failed', errorMessage(e)));
      loaded.reload(true);
    }
  };

  const list = groups ?? loaded.data ?? [];
  return (
    <Screen
      title={t('groups_title')}
      onBack={() => navigate(-1)}
      actions={
        list.length > 1 || reordering ? (
          <IconButton icon={reordering ? 'Check' : 'SwapVert'} label={t(reordering ? 'groups_reorder_done' : 'groups_reorder')} tone="on-surface" onClick={() => setReordering((r) => !r)} />
        ) : undefined
      }
    >
      {loaded.state.status === 'loading' && !groups ? (
        <GroupsSkeleton />
      ) : loaded.state.status === 'error' && !groups ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <div className="stack" style={{ paddingTop: 8, paddingBottom: 24 }}>
          <InfoBanner title={t('groups_info_title')} text={t('groups_info_text')} icon="Workspaces" />
          {list.length === 0 ? (
            <div style={{ paddingTop: 24 }}>
              <EmptyState icon="Workspaces" title={t('groups_empty_title')} message={t('groups_empty_message')} />
            </div>
          ) : (
            <>
              <h2 className="title-small on-surface-variant" style={{ margin: '24px 4px 8px' }}>
                {tp('groups_count', list.length)}
              </h2>
              <div className="stack" style={{ gap: GROUP_GAP }}>
                {list.map((group, i) => (
                  <GroupRow
                    key={group.id}
                    group={group}
                    position={i + 1}
                    index={i}
                    count={list.length}
                    reordering={reordering}
                    canMoveUp={i > 0 && movingId === null}
                    canMoveDown={i < list.length - 1 && movingId === null}
                    selected={group.id === selected}
                    onClick={() => navigate(paths.objectGroup(group.id))}
                    // Desktop: the rename opens in the pane beside the list; elsewhere in a dialog as on Android.
                    onRename={() => (split ? navigate(paths.editObjectGroup(group.id)) : setRename(group))}
                    onMove={(delta) => void move(group.id, delta)}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {rename ? (
        <GroupRenameDialog
          group={rename}
          otherTitles={list.filter((g) => g.id !== rename.id).map((g) => g.title)}
          onDismiss={() => setRename(null)}
          onRenamed={(updated) => {
            setRename(null);
            snackbar.show(t('groups_renamed', updated.title));
          }}
        />
      ) : null}
    </Screen>
  );
}

/**
 * One group: its position in a tonal circle and its title. Outside reorder mode the row opens the group and has a menu
 * (rename, move up, move down); in reorder mode it shows up/down buttons instead.
 */
function GroupRow({
  group, position, index, count, reordering, canMoveUp, canMoveDown, selected, onClick, onRename, onMove,
}: {
  group: ObjectGroup; position: number; index: number; count: number; reordering: boolean; canMoveUp: boolean; canMoveDown: boolean; selected: boolean;
  onClick: () => void; onRename: () => void; onMove: (delta: number) => void;
}) {
  return (
    <div className={`lp-list-item${selected ? ' selected' : ''}`} style={{ ...groupedRadius(index, count), padding: '0 4px 0 0', gap: 0 }}>
      <button
        type="button"
        data-row
        className="row gap-16 grow"
        aria-current={selected ? 'true' : undefined}
        disabled={reordering}
        onClick={onClick}
        aria-label={`${group.title}, ${t('common_open_detail')}`}
        style={{ minHeight: 64, padding: '8px 0 8px 16px', border: 0, background: 'none', color: 'inherit', textAlign: 'left', cursor: reordering ? 'default' : 'pointer', font: 'inherit', minWidth: 0 }}
      >
        <PositionBadge position={position} />
        <span className="grow body-large clamp-2" style={{ minWidth: 0 }}>{group.title}</span>
      </button>
      {reordering ? (
        <>
          <IconButton icon="KeyboardArrowUp" label={t('groups_move_up_description', group.title)} disabled={!canMoveUp} onClick={() => onMove(-1)} />
          <IconButton icon="KeyboardArrowDown" label={t('groups_move_down_description', group.title)} disabled={!canMoveDown} onClick={() => onMove(1)} />
        </>
      ) : (
        <OverflowMenu
          label={t('groups_row_menu_description', group.title)}
          items={[
            { label: t('groups_rename'), icon: 'DriveFileRenameOutline', onClick: onRename },
            { label: t('groups_move_up'), icon: 'ArrowUpward', onClick: () => onMove(-1), disabled: !canMoveUp },
            { label: t('groups_move_down'), icon: 'ArrowDownward', onClick: () => onMove(1), disabled: !canMoveDown },
          ]}
        />
      )}
    </div>
  );
}

/** The group's position (1-based) in a tonal circle; read as "Pořadí 3". */
function PositionBadge({ position }: { position: number }) {
  return (
    <span
      role="img"
      aria-label={t('groups_position_description', position)}
      className="title-medium tnum"
      style={{ width: 40, height: 40, borderRadius: 20, flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--secondary-container)', color: 'var(--on-secondary-container)' }}
    >
      {position}
    </span>
  );
}

function GroupsSkeleton() {
  return (
    <div className="stack" style={{ gap: GROUP_GAP, paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={96} radius={16} />
      <div style={{ height: 40 }} />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} height={64} style={groupedRadius(i, 5)} />
      ))}
    </div>
  );
}
