/*
 * "Kategorie" (Android: ui/categories/CategoriesScreen.kt): expenses or income of the period by category as a donut
 * (top 6 + Ostatní) and a full ranking with shares; categories without activity can be shown at the bottom. A click
 * opens the category's detail; the FAB creates a new category in a bottom sheet (name, notes, group). On desktop
 * (web only) the detail and the editor open in the pane beside the list (MasterDetail).
 *
 * The period and the direction live in the URL (?period=, ?direction=income), so going back keeps them, as the
 * Android ViewModel does.
 */
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Category } from '@/domain/models';
import { useLoad } from '@/app/data';
import { paths } from '@/app/paths';
import { type Period, parsePeriodParam, periodParam, thisMonth } from '@/domain/period';
import { Big } from '@/lib/decimal';
import { formatMaskedMoney, formatMoneyCompact } from '@/format/money';
import { t } from '@/i18n/i18n';
import { CHART_OTHER, CHART_PALETTE, ChartLegend, DonutChart } from '@/ui/charts/Charts';
import { shareFractions } from '@/ui/charts/chartMath';
import { Button, Fab } from '@/ui/components/Buttons';
import { Card, SectionHeader } from '@/ui/components/Cards';
import { SegmentedButtons } from '@/ui/components/Fields';
import { MoneyText, useHideAmounts, useMoneyString } from '@/ui/components/Money';
import { PeriodSelector } from '@/ui/components/PeriodSelector';
import { useMasterDetail, useMasterSearchParams, useSelectedDetail } from '@/ui/components/MasterDetail';
import { Screen } from '@/ui/components/Screen';
import { useSnackbar } from '@/ui/components/Snackbar';
import { EmptyState, ErrorState, Skeleton } from '@/ui/components/States';
import { CategoryEditorSheet } from './CategoryEditorSheet';
import { CategoryRankRow, GROUP_GAP, InactiveCategoryRow, UpdatingIndicator, groupedRadius } from './CategoryParts';
import {
  type CategoriesData, type CategoryBreakdown, type CategoryDirection, assignSliceColors, categoryBreakdown, formatShare, otherLabelClashes,
} from './categoryModels';

/** Amounts from this size on are shown compactly in the donut hole ("125 tis. Kč"). */
const COMPACT_FROM = new Big(100_000);

export default function CategoriesScreen() {
  const navigate = useNavigate();
  const snackbar = useSnackbar();
  const [params, setParams] = useMasterSearchParams();
  const split = !!useMasterDetail()?.split;
  const selected = useSelectedDetail();
  const period = parsePeriodParam(params.get('period')) ?? thisMonth();
  const direction: CategoryDirection = params.get('direction') === 'income' ? 'income' : 'expenses';
  const [showInactive, setShowInactive] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const setPeriod = (p: Period) => setParam('period', periodParam(p));

  const loaded = useLoad<CategoriesData>(
    async (source) => {
      const [categories, primary] = await Promise.all([source.firefly.categories(period.start, period.end), source.firefly.primaryCurrency()]);
      const seen = new Set<string>();
      return { primary, categories: categories.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true))) };
    },
    [period.start, period.end],
  );
  // While another period loads, the old data stays visible (dimmed), as on Android.
  const last = useRef<CategoriesData | undefined>(undefined);
  if (loaded.data) last.current = loaded.data;
  const shown = loaded.data ?? (loaded.state.status === 'loading' ? last.current : undefined);
  const updating = loaded.state.status === 'loading' && shown !== undefined;

  const onSaved = (category: Category, created: boolean) => {
    setEditorOpen(false);
    if (created) {
      snackbar.show(t('categories_created', category.name), { actionLabel: t('categories_open'), onAction: () => navigate(paths.category(category.id)) });
    } else {
      snackbar.show(t('categories_updated', category.name));
    }
  };

  return (
    <Screen
      title={t('common_categories')}
      onBack={() => navigate(-1)}
      // Desktop: the editor opens in the pane beside the list; elsewhere in a bottom sheet as on Android.
      fab={loaded.state.status === 'success' ? <Fab label={t('categories_new')} onClick={() => (split ? navigate(paths.newCategory()) : setEditorOpen(true))} /> : undefined}
    >
      <PeriodSelector value={period} onChange={setPeriod} />
      <UpdatingIndicator visible={updating} />
      {shown ? (
        <div style={{ opacity: updating ? 0.5 : 1, transition: 'opacity 0.2s', paddingTop: 8, paddingBottom: 96 }}>
          <CategoriesList
            data={shown}
            direction={direction}
            showInactive={showInactive}
            onDirectionChange={(d) => setParam('direction', d === 'income' ? 'income' : null)}
            onToggleInactive={() => setShowInactive((s) => !s)}
            openId={selected}
            onOpen={(id) => navigate(paths.category(id))}
          />
        </div>
      ) : loaded.state.status === 'error' ? (
        <ErrorState error={loaded.state.error} onRetry={() => loaded.reload()} />
      ) : (
        <CategoriesSkeleton />
      )}
      {editorOpen ? <CategoryEditorSheet category={null} onSaved={onSaved} onDismiss={() => setEditorOpen(false)} /> : null}
    </Screen>
  );
}

function CategoriesList({
  data,
  direction,
  showInactive,
  onDirectionChange,
  onToggleInactive,
  openId,
  onOpen,
}: {
  data: CategoriesData;
  direction: CategoryDirection;
  showInactive: boolean;
  onDirectionChange: (d: CategoryDirection) => void;
  onToggleInactive: () => void;
  /** The category open beside the list (desktop). */
  openId: string | null;
  onOpen: (id: string) => void;
}) {
  const breakdown = useMemo(() => categoryBreakdown(data.categories, data.primary, direction), [data, direction]);
  const sliceColors = useMemo(
    () => assignSliceColors(breakdown.slices.map((s) => s.name), breakdown.slices.map((s) => s.isOther), CHART_PALETTE, CHART_OTHER),
    [breakdown],
  );
  const [selected, setSelected] = useState<{ breakdown: CategoryBreakdown; index: number } | null>(null);
  const selectedIndex = selected?.breakdown === breakdown ? selected.index : null;
  const select = (index: number | null) => setSelected(index === null ? null : { breakdown, index });

  if (data.categories.length === 0) {
    return <EmptyState icon="Category" title={t('categories_empty_title')} message={t('categories_empty_message')} />;
  }

  return (
    <div className="stack">
      <SegmentedButtons<CategoryDirection>
        segments={[
          { value: 'expenses', label: t('common_expenses') },
          { value: 'income', label: t('common_income') },
        ]}
        value={direction}
        onChange={onDirectionChange}
      />
      {breakdown.rows.length === 0 ? (
        <EmptyState
          icon="DonutLarge"
          title={t(direction === 'expenses' ? 'categories_no_expenses_title' : 'categories_no_income_title')}
          message={t('categories_no_activity_message')}
        />
      ) : (
        <>
          <div className="mt-16">
            <CategoryDonutCard breakdown={breakdown} colors={sliceColors} selected={selectedIndex} onSelect={select} />
          </div>
          <div style={{ padding: '20px 4px 4px' }}>
            <SectionHeader title={t('categories_list_title')} />
          </div>
          <div className="stack" style={{ gap: GROUP_GAP }}>
            {breakdown.rows.map((row, i) => (
              <CategoryRankRow
                key={row.id}
                row={row}
                color={row.sliceIndex !== null ? (sliceColors[row.sliceIndex] ?? CHART_OTHER) : CHART_OTHER}
                index={i}
                count={breakdown.rows.length}
                selected={row.id === openId}
                onClick={() => onOpen(row.id)}
              />
            ))}
          </div>
        </>
      )}
      {breakdown.inactive.length > 0 ? (
        <>
          <div className="row mt-16" style={{ justifyContent: 'center' }}>
            <Button variant="text" icon={showInactive ? 'VisibilityOff' : 'Visibility'} onClick={onToggleInactive}>
              {showInactive ? t('categories_hide_inactive') : t('categories_show_inactive', breakdown.inactive.length)}
            </Button>
          </div>
          {showInactive ? (
            <>
              <div style={{ padding: '20px 4px 4px' }}>
                <SectionHeader title={t('categories_section_inactive')} />
              </div>
              <div className="stack" style={{ gap: GROUP_GAP }}>
                {breakdown.inactive.map((row, i) => (
                  <InactiveCategoryRow key={row.id} row={row} index={i} count={breakdown.inactive.length} selected={row.id === openId} onClick={() => onOpen(row.id)} />
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Donut of the direction with the total (or the selected slice) in the hole and a selectable legend. */
function CategoryDonutCard({ breakdown, colors, selected, onSelect }: { breakdown: CategoryBreakdown; colors: string[]; selected: number | null; onSelect: (i: number | null) => void }) {
  const money = useMoneyString();
  const hidden = useHideAmounts();
  const { slices, currency } = breakdown;
  const plainOther = t('common_other');
  const otherLabel = otherLabelClashes(plainOther, slices.filter((s) => !s.isOther).map((s) => s.name)) ? t('charts_other_combined') : plainOther;
  const labels = slices.map((s) => (s.isOther ? otherLabel : s.name));
  const shares = shareFractions(slices.map((s) => Number(s.amount.toString())));
  const donut = slices.map((s, i) => ({ label: labels[i], value: Number(s.amount.toString()), color: colors[i] ?? CHART_OTHER }));

  return (
    <Card padding="none" xl>
      <div className="stack" style={{ padding: '24px 12px 12px', alignItems: 'center' }}>
        <DonutChart
          slices={donut}
          size={200}
          thickness={26}
          selectedIndex={selected}
          onSliceSelected={onSelect}
          center={(index) => {
            const slice = index !== null ? slices[index] : undefined;
            const amount = slice?.amount ?? breakdown.total;
            return (
              <>
                <span className="label-medium on-surface-variant ellipsis" style={{ maxWidth: '100%' }}>{index !== null ? labels[index] : t('common_total')}</span>
                {amount.abs().gte(COMPACT_FROM) ? (
                  <span className="amount-list tnum">{hidden ? formatMaskedMoney(currency) : formatMoneyCompact(amount, currency)}</span>
                ) : (
                  <MoneyText amount={amount} currency={currency} className="amount-list" />
                )}
                {index !== null && shares[index] !== undefined ? <span className="label-medium on-surface-variant tnum">{formatShare(shares[index])}</span> : null}
              </>
            );
          }}
        />
        <div style={{ height: 20 }} />
        <div style={{ width: '100%' }}>
          <ChartLegend
            items={donut.map((d, i) => ({ label: d.label, color: d.color, valueText: money(slices[i].amount, currency), share: shares[i] }))}
            selectedIndex={selected}
            onItemClick={(i) => onSelect(selected === i ? null : i)}
          />
        </div>
      </div>
    </Card>
  );
}

function CategoriesSkeleton() {
  return (
    <div className="stack" style={{ gap: GROUP_GAP, paddingTop: 8 }} aria-busy="true" aria-label={t('common_loading')}>
      <Skeleton height={40} radius={20} />
      <div style={{ height: 16 }} />
      <Skeleton height={320} radius={28} />
      <div style={{ height: 44 }} />
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} height={76} style={groupedRadius(i, 4)} />
      ))}
    </div>
  );
}
