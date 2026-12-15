/*
 * Formatting of the receipt notes and the AI warnings in the UI language (Android: AiFormat in ReceiptParser.kt). Only
 * a currency CODE is known here (no Currency object), so money shows "Kč" for CZK in Czech and the code otherwise:
 * Czech "1 234,50 Kč", English "1,234.50 CZK". Numbers and dates go through src/format like everything else.
 */
import type { Big } from '@/lib/decimal';
import { scaleOf } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import { language } from '@/i18n/i18n';
import { NBSP, formatNumber } from '@/format/money';
import { formatDate } from '@/format/date';

const MAX_DECIMALS = 4;

export const aiFormat = {
  /** At least [minDecimals] decimals, more only when the value has them (at most 4). */
  number(value: Big, minDecimals: number): string {
    const scale = Math.min(MAX_DECIMALS, Math.max(0, minDecimals, scaleOf(value)));
    return formatNumber(value, scale);
  },

  money(value: Big, currency: string | null): string {
    const unit = currency === null ? null : currency === 'CZK' && language() === 'cs' ? 'Kč' : currency;
    return aiFormat.number(value, 2) + (unit ? NBSP + unit : '');
  },

  /** "8. 12. 2026" / "Dec 8, 2026". */
  date(date: LocalDate): string {
    return formatDate(date);
  },
};
