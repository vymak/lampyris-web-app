/*
 * Texts of recurrence schedules (Android: ui/recurrences/RecurrenceTexts.kt): "Každý měsíc 15.", "Každý týden
 * v pondělí", "Každý 2. čtvrtek v měsíci", "Každý rok 3. 5.", "Každé 2 měsíce 15.".
 */
import type { RecurrenceRepetition, RepetitionType, WeekendHandling } from '@/domain/models';
import { formatDate, formatDateShort, weekdayNameShort } from '@/format/date';
import { formatOrdinal } from '@/format/money';
import { localDate, type LocalDate } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { repetitionRule, type MonthDay, type RepetitionRule } from './recurrenceLogic';

/** "3. 5." / "May 3" (any year that has the day: a leap year, so 29 February works too). */
export const formatMonthDay = (md: MonthDay) => formatDateShort(localDate(2024, md.month, md.day));

/** Short capitalised weekday for chips: "Po", "Út", ... */
export function weekdayChipLabel(day: number): string {
  const s = weekdayNameShort(day);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Human schedule of [rule] with [skip]. Without a parsable rule the server's own [fallback] text is shown.
 */
export function repetitionText(rule: RepetitionRule | null, skip: number, fallback?: string | null): string {
  const n = Math.max(skip, 0) + 1;
  if (!rule) return fallback?.trim() ? fallback : t('common_unknown');
  switch (rule.type) {
    case 'daily':
      return n === 1 ? t('recur_sched_daily') : tp('recur_sched_every_days', n, n);
    case 'weekly': {
      const day = t(`recur_weekday_in_${rule.dayOfWeek}`);
      return n === 1 ? t('recur_sched_weekly', day) : tp('recur_sched_every_weeks', n, n, day);
    }
    case 'monthly':
      return n === 1 ? t('recur_sched_monthly', rule.dayOfMonth) : tp('recur_sched_every_months', n, n, rule.dayOfMonth);
    case 'ndom': {
      const base = t(`recur_sched_ndom_${rule.dayOfWeek}`, formatOrdinal(rule.week));
      return n === 1 ? base : tp('recur_sched_ndom_every_months', n, base, n);
    }
    case 'yearly': {
      const date = formatMonthDay(rule.monthDay);
      return n === 1 ? t('recur_sched_yearly', date) : tp('recur_sched_every_years', n, n, date);
    }
  }
}

/** Schedule text of a stored repetition (the server's description when the moment cannot be parsed). */
export const repetitionTextOf = (r: RecurrenceRepetition) => repetitionText(repetitionRule(r), r.skip, r.description);

export function weekendLabel(weekend: WeekendHandling): string {
  switch (weekend) {
    case 1: return t('recur_weekend_keep');
    case 2: return t('recur_weekend_skip');
    case 3: return t('recur_weekend_friday');
    case 4: return t('recur_weekend_monday');
  }
}

export function repetitionTypeLabel(type: RepetitionType): string {
  switch (type) {
    case 'daily': return t('common_freq_daily');
    case 'weekly': return t('common_freq_weekly');
    case 'monthly': return t('common_freq_monthly');
    case 'ndom': return t('recur_rep_ndom');
    case 'yearly': return t('common_freq_yearly');
  }
}

/** "Každý měsíc", "Každý 2. měsíc", ... for the interval (skip) selector. */
export function intervalLabel(type: RepetitionType, skip: number): string {
  const n = Math.max(skip, 0) + 1;
  const unit = type === 'daily' ? 'day' : type === 'weekly' ? 'week' : type === 'yearly' ? 'year' : 'month';
  return n === 1 ? t(`recur_interval_${unit}_1`) : t(`recur_interval_${unit}_n`, n);
}

/** "Navždy", "Do 31. 12. 2027" or "12 opakování". */
export function endConditionText(repeatUntil: LocalDate | null, nrOfRepetitions: number | null): string {
  if (repeatUntil) return t('recur_end_until_value', formatDate(repeatUntil));
  if (nrOfRepetitions !== null && nrOfRepetitions > 0) return tp('recur_end_count_value', nrOfRepetitions);
  return t('recur_end_forever');
}

/** Name of Firefly III's built-in cash account. */
export const CASH_ACCOUNT_NAME = '(cash)';

/** Account name for display; Firefly III's cash account "(cash)" becomes "Hotovost". */
export function accountDisplayName(name: string | null | undefined): string {
  if (!name?.trim()) return t('common_unknown');
  if (name.trim() === CASH_ACCOUNT_NAME) return t('common_account_type_cash');
  return name;
}
