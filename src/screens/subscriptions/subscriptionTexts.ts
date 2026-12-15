/*
 * Texts of the subscription screens built from the pure logic (Android: frequencyLabel, subtitle and
 * formatAmountRange of SubscriptionCards.kt).
 */
import type { Currency, Subscription } from '@/domain/models';
import { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import { NBSP, currencySymbol, formatMoney, formatNumber } from '@/format/money';
import { formatRelativeDays } from '@/format/date';
import { t, tp } from '@/i18n/i18n';
import { repeatFrequencyLabel } from '@/ui/components/labels';
import { type SubscriptionItem, frequencyText } from './subscriptionMath';

/** [frequency] (API value) with [skip], capitalised: "Měsíčně", "Každé 2 měsíce", "Každých 5 týdnů". */
export function frequencyLabel(frequency: string, skip: number): string {
  const f = frequencyText(frequency, skip);
  let text: string;
  switch (f.kind) {
    case 'plain':
      text = repeatFrequencyLabel(f.frequency);
      break;
    case 'days':
      text = tp('subs_freq_every_days', f.count);
      break;
    case 'weeks':
      text = tp('subs_freq_every_weeks', f.count);
      break;
    case 'months':
      text = tp('subs_freq_every_months', f.count);
      break;
    case 'years':
      text = tp('subs_freq_every_years', f.count);
      break;
    case 'raw':
      text = f.value;
      break;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const subscriptionFrequencyLabel = (s: Subscription) => frequencyLabel(s.repeatFrequency, s.skip);

/** "Měsíčně · platba za 5 dní", "Měsíčně · splatné před 3 dny", "Ročně · další za 52 dní". */
export function subscriptionSubtitle(item: SubscriptionItem, today: LocalDate): string {
  const frequency = subscriptionFrequencyLabel(item.subscription);
  const next = item.nextDate;
  if (!next) return frequency;
  const relative = formatRelativeDays(next, today);
  const key = item.status === 'OVERDUE' ? 'subs_due_overdue' : item.status === 'EXPECTED' ? 'subs_due_expected' : 'subs_due_next';
  return t('subs_line', frequency, t(key, relative));
}

/**
 * "449,00–520,00 Kč" (NBSP before the symbol, as formatMoney does). Where formatMoney puts the symbol first (English
 * "$449.00"), both ends carry it: "$449.00–$520.00".
 */
export function formatAmountRange(min: Big, max: Big, currency: Currency): string {
  const decimals = Math.min(8, Math.max(0, currency.decimals));
  const symbol = currencySymbol(currency);
  if (formatMoney(new Big(1), currency).startsWith(symbol)) return `${formatMoney(min, currency)}–${formatMoney(max, currency)}`;
  return `${formatNumber(min, decimals)}–${formatNumber(max, decimals)}${NBSP}${symbol}`;
}
