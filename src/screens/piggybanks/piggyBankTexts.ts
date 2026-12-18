/*
 * Texts of the piggy bank screens shared by the editor and the detail.
 */
import type { Currency } from '@/domain/models';
import type { Big } from '@/lib/decimal';
import { t } from '@/i18n/i18n';

/** The text of the delete confirmation: what is deleted, what is no longer set aside and that it can't be undone. */
export function deletePiggyBankText(name: string, saved: Big, currency: Currency | null, money: (amount: Big, currency: Currency) => string): string {
  const parts = [t('piggy_editor_delete_text', name.trim())];
  if (currency && saved.gt(0)) parts.push(t('piggy_editor_delete_text_saved', money(saved, currency)));
  parts.push(t('piggy_editor_delete_text_end'));
  return parts.join(' ');
}
