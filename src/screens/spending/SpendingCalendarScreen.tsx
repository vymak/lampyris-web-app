/*
 * "Kalendář výdajů" (Android: ui/spending/SpendingCalendarScreen.kt + SpendingCalendarViewModel.kt): the expenses of a
 * month day by day, coloured by how much was spent; a click on a day lists its expenses. The month comes from
 * ?month=YYYY-MM (default: this month; later months are not offered). A month shown once is kept until something is
 * saved anywhere.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { isAbort } from '@/domain/errors';
import { formatDateLongWithWeekday, formatMonthYear, weekdayNameShort } from '@/format/date';
import { formatMaskedMoney, formatMoney, formatMoneyCompact } from '@/format/money';
import { t } from '@/i18n/i18n';
import { parts, type LocalDate } from '@/lib/dates';
import { IconButton } from '@/ui/components/Buttons';
import { MoneyText, useHideAmounts } from '@/ui/components/Money';
import { Screen } from '@/ui/components/Screen';
import { ErrorState, LoadingState } from '@/ui/components/States';
import { DayGroupedTransactions, TransactionListItem } from '@/ui/components/TransactionList';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { primaryOrNull, useToday } from '@/screens/dashboard/DashboardCommon';
import { amountOn, intensity, spendingCalendarMonth, type SpendingCalendarMonth } from './spendingCalendar';
import { addMonthsTo, loadWithdrawals, monthEnd, monthOfDate, monthStart, parseYearMonth, type YearMonth } from './spendingDays';

type Data = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'success'; data: SpendingCalendarMonth };

export default function SpendingCalendarScreen() {
  const navigate = useNavigate();
  const source = useData();
  const today = useToday();
  const current = monthOfDate(today);
  const [params, setParams] = useSearchParams();
  const requested = parseYearMonth(params.get('month'));
  const month: YearMonth = requested && requested <= current ? requested : current;
  const canGoNext = month < current;

  const [data, setData] = useState<Data>({ status: 'loading' });
  const [selectedDay, setSelectedDay] = useState<LocalDate | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [changeCount, setChangeCount] = useState(0);
  const cache = useRef(new Map<YearMonth, SpendingCalendarMonth>());
  const seq = useRef(0);
  const lastMonth = useRef<YearMonth | null>(null);

  useEffect(
    () =>
      source.changes.subscribe(() => {
        cache.current.clear();
        setChangeCount((n) => n + 1);
      }),
    [source],
  );

  useEffect(() => {
    const n = ++seq.current;
    const cached = cache.current.get(month);
    if (cached) {
      setData({ status: 'success', data: cached });
      lastMonth.current = month;
      return;
    }
    // After a write the shown month reloads silently.
    const silent = lastMonth.current === month && changeCount > 0;
    if (!silent) setData({ status: 'loading' });
    lastMonth.current = month;
    (async () => {
      const primary = await primaryOrNull(source);
      const end = monthEnd(month) < today ? monthEnd(month) : today;
      const withdrawals = await loadWithdrawals(source.firefly, monthStart(month), end);
      return spendingCalendarMonth(month, withdrawals, primary, today);
    })().then(
      (result) => {
        if (n !== seq.current) return;
        cache.current.set(month, result);
        setData({ status: 'success', data: result });
      },
      (error) => {
        if (n !== seq.current || isAbort(error)) return;
        setData((prev) => (silent && prev.status === 'success' ? prev : { status: 'error', error }));
      },
    );
  }, [source, month, today, retryCount, changeCount]);

  const desktop = useIsDesktop();
  const showMonth = (next: YearMonth) => {
    setSelectedDay(null);
    setParams(next === current ? {} : { month: next }, { replace: true });
  };

  const switcher = (
    <div className="cal-switcher">
      <IconButton icon="KeyboardArrowLeft" label={t('common_period_previous')} onClick={() => showMonth(addMonthsTo(month, -1))} />
      <h2>{formatMonthYear(month, true)}</h2>
      <IconButton icon="KeyboardArrowRight" label={t('common_period_next')} disabled={!canGoNext} onClick={() => canGoNext && showMonth(addMonthsTo(month, 1))} />
    </div>
  );
  return (
    <Screen title={t('spending_calendar_title')} onBack={() => navigate(-1)} wide={desktop}>
      {desktop && data.status === 'success' ? null : switcher}
      {data.status === 'loading' ? (
        <LoadingState />
      ) : data.status === 'error' ? (
        <ErrorState error={data.error} onRetry={() => setRetryCount((c) => c + 1)} />
      ) : (
        <MonthView
          month={data.data}
          desktop={desktop}
          switcher={switcher}
          today={today}
          selectedDay={selectedDay}
          onSelectDay={(day) => setSelectedDay((prev) => (prev === day ? null : day))}
          onOpenTransaction={(id) => navigate(paths.transaction(id))}
        />
      )}
    </Screen>
  );
}

function MonthView({ month, desktop, switcher, today, selectedDay, onSelectDay, onOpenTransaction }: {
  month: SpendingCalendarMonth;
  /** The expenses beside the calendar (web only): of the chosen day, else of the whole month. */
  desktop: boolean;
  /** The month with its arrows, above the calendar on a desktop. */
  switcher: ReactNode;
  today: LocalDate;
  selectedDay: LocalDate | null;
  onSelectDay: (day: LocalDate) => void;
  onOpenTransaction: (id: string) => void;
}) {
  const groups = selectedDay ? (month.groupsByDay.get(selectedDay) ?? []) : [];
  const calendar = (
    <>
      <div className="cal-summary">
        <SummaryValue label={t('common_spent')} month={month} value={month.total} />
        <SummaryValue label={t('spending_calendar_average')} month={month} value={month.average} />
      </div>
      <CalendarGrid month={month} today={today} selectedDay={selectedDay} onSelectDay={onSelectDay} />
      {!month.complete ? <div className="cal-note">{t('spending_incomplete')}</div> : null}
      {month.omittedCurrencies.length > 0 && month.currency ? <div className="cal-note">{t('dashboard_categories_other_currencies', month.currency.code)}</div> : null}
    </>
  );
  const dayList = (
    <>
      {selectedDay === null ? (
        <p className="body-medium on-surface-variant" style={{ margin: 0, padding: '16px 4px' }}>{t('spending_calendar_pick_day')}</p>
      ) : (
        <>
          <h3 className="cal-day-header">{formatDateLongWithWeekday(selectedDay)}</h3>
          {groups.length === 0 ? (
            <div className="cal-note">{t('spending_calendar_day_empty')}</div>
          ) : (
            <div className="lp-list">
              {groups.map((g) => (
                <TransactionListItem key={g.id} group={g} onClick={() => onOpenTransaction(g.id)} />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
  if (!desktop)
    return (
      <div style={{ paddingBottom: 24 }}>
        {calendar}
        {dayList}
      </div>
    );
  const all = [...month.groupsByDay.keys()].sort().reverse().flatMap((day) => month.groupsByDay.get(day) ?? []);
  return (
    <div className="lp-split">
      <div className="lp-split-main">
        {switcher}
        {calendar}
      </div>
      <div className="lp-split-list">
        {selectedDay === null && all.length > 0 ? (
          <section aria-label={t('web_insights_all_expenses')}>
            <h3 className="title-large" style={{ margin: 0, padding: '8px 4px 0' }}>{t('web_insights_all_expenses')}</h3>
            <p className="body-small on-surface-variant" style={{ margin: 0, padding: '0 4px' }}>{t('spending_calendar_pick_day')}</p>
            <DayGroupedTransactions groups={all} onOpen={onOpenTransaction} />
          </section>
        ) : (
          dayList
        )}
      </div>
    </div>
  );
}

function SummaryValue({ label, month, value }: { label: string; month: SpendingCalendarMonth; value: SpendingCalendarMonth['total'] }) {
  return (
    <div className="stack" style={{ minWidth: 0 }}>
      <span className="label-medium on-surface-variant">{label}</span>
      {month.currency ? <MoneyText amount={value} currency={month.currency} className="amount-list" /> : <span className="amount-list">–</span>}
    </div>
  );
}

function CalendarGrid({ month, today, selectedDay, onSelectDay }: {
  month: SpendingCalendarMonth;
  today: LocalDate;
  selectedDay: LocalDate | null;
  onSelectDay: (day: LocalDate) => void;
}) {
  const hidden = useHideAmounts();
  return (
    <div className="cal-grid">
      {[1, 2, 3, 4, 5, 6, 7].map((d) => (
        <div key={d} className="cal-weekday" aria-hidden>
          {weekdayNameShort(d)}
        </div>
      ))}
      {month.weeks.flat().map((day, i) =>
        day === null ? (
          <div key={`empty-${i}`} />
        ) : (
          <DayCell key={day} day={day} month={month} isToday={day === today} selected={day === selectedDay} hidden={hidden} onClick={() => onSelectDay(day)} />
        ),
      )}
    </div>
  );
}

function DayCell({ day, month, isToday, selected, hidden, onClick }: {
  day: LocalDate;
  month: SpendingCalendarMonth;
  isToday: boolean;
  selected: boolean;
  hidden: boolean;
  onClick: () => void;
}) {
  const amount = amountOn(month, day);
  const level = intensity(month, day);
  const background = level > 0 ? `color-mix(in srgb, var(--expense) ${Math.round((0.15 + 0.65 * level) * 100)}%, transparent)` : 'var(--surface-container-high)';
  const color = level > 0.6 ? '#fff' : 'var(--on-surface)';
  const currency = month.currency;
  const description =
    amount.eq(0) || !currency
      ? formatDateLongWithWeekday(day)
      : t('spending_calendar_day_description', formatDateLongWithWeekday(day), hidden ? formatMaskedMoney(currency) : formatMoney(amount, currency));
  return (
    <button type="button" className="cal-day" style={{ background, color }} aria-pressed={selected} aria-label={description} title={description} onClick={onClick}>
      <span className={`cal-day-number${isToday ? ' today' : ''}`}>{parts(day).day}</span>
      {!hidden && amount.gt(0) ? <span className="cal-day-amount">{formatMoneyCompact(amount)}</span> : null}
    </button>
  );
}
