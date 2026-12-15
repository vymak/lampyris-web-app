/*
 * "‹ Prosinec 2026 ›" (Android: ui/components/PeriodSelector.kt): arrows move by one period, the label opens presets
 * and a custom range (DateRangeDialog).
 */
import { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../Icon';
import { Button, IconButton } from './Buttons';
import { Dialog } from './Dialogs';
import { TextField } from './Fields';
import { t } from '@/i18n/i18n';
import {
  type Period, last12Months, last30Days, lastMonth, period as makePeriod, periodLabel, samePeriod, shiftPeriod, thisMonth, thisYear,
} from '@/domain/period';
import { isValidLocalDate, today as todayDate } from '@/lib/dates';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function PeriodSelector({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [menu, setMenu] = useState(false);
  const [custom, setCustom] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const today = todayDate();
  const presets: { key: string; icon: IconName; period: Period }[] = [
    { key: 'common_period_this_month', icon: 'Today', period: thisMonth(today) },
    { key: 'common_period_last_month', icon: 'History', period: lastMonth(today) },
    { key: 'common_period_last_30_days', icon: 'DateRange', period: last30Days(today) },
    { key: 'common_period_last_12_months', icon: 'EventRepeat', period: last12Months(today) },
    { key: 'common_period_this_year', icon: 'CalendarMonth', period: thisYear(today) },
  ];

  useEffect(() => {
    if (!menu) return;
    const onDoc = (e: MouseEvent) => {
      if (anchor.current && !anchor.current.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [menu]);

  const label = capitalize(periodLabel(value));
  return (
    <div className="lp-period">
      <IconButton icon="ChevronLeft" label={t('common_period_previous')} onClick={() => onChange(shiftPeriod(value, -1))} />
      <div ref={anchor} className="grow" style={{ position: 'relative', display: 'flex', justifyContent: 'center' }}>
        <button
          type="button"
          className="row"
          aria-label={t('common_period_selected', label)}
          aria-haspopup="menu"
          onClick={() => setMenu((m) => !m)}
          style={{ minHeight: 48, padding: '0 12px 0 20px', borderRadius: 999, border: 0, background: 'var(--surface-container-high)', color: 'var(--on-surface)', cursor: 'pointer', gap: 4, maxWidth: '100%' }}
        >
          <span className="title-medium ellipsis">{label}</span>
          <Icon icon="ArrowDropDown" />
        </button>
        {menu ? (
          <div className="lp-menu" role="menu" style={{ top: 52, left: '50%', transform: 'translateX(-50%)', borderRadius: 'var(--shape-lg)' }}>
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                role="menuitem"
                className="lp-menu-item"
                onClick={() => {
                  setMenu(false);
                  onChange(p.period);
                }}
              >
                <Icon icon={p.icon} size={20} />
                <span className="grow">{t(p.key)}</span>
                {samePeriod(p.period, value) ? <Icon icon="Check" size={20} /> : null}
              </button>
            ))}
            <hr className="lp-divider" style={{ margin: '4px 0' }} />
            <button
              type="button"
              role="menuitem"
              className="lp-menu-item"
              onClick={() => {
                setMenu(false);
                setCustom(true);
              }}
            >
              <Icon icon="EditCalendar" size={20} />
              <span className="grow">{t('common_period_custom')}</span>
            </button>
          </div>
        ) : null}
      </div>
      <IconButton icon="ChevronRight" label={t('common_period_next')} onClick={() => onChange(shiftPeriod(value, 1))} />
      {custom ? (
        <DateRangeDialog
          initial={value}
          onDismiss={() => setCustom(false)}
          onConfirm={(p) => {
            setCustom(false);
            onChange(p);
          }}
        />
      ) : null}
    </div>
  );
}

export function DateRangeDialog({ initial, onDismiss, onConfirm }: { initial: Period | null; onDismiss: () => void; onConfirm: (p: Period) => void }) {
  const [start, setStart] = useState(initial?.start ?? todayDate());
  const [end, setEnd] = useState(initial?.end ?? todayDate());
  const valid = isValidLocalDate(start) && isValidLocalDate(end) && end >= start;
  return (
    <Dialog
      title={t('common_period_picker_title')}
      onDismiss={onDismiss}
      narrow
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onConfirm(makePeriod(start, end))}>
            {t('common_ok')}
          </Button>
        </>
      }
    >
      <div className="stack gap-16" style={{ paddingTop: 8 }}>
        <TextField type="date" label={t('common_date')} value={start} onChange={setStart} labelBackground="var(--surface-container-high)" />
        <TextField type="date" label={t('common_date')} value={end} onChange={setEnd} min={start} labelBackground="var(--surface-container-high)" />
      </div>
    </Dialog>
  );
}
