/*
 * Small helpers shared by the accounts list, the account detail and the editor (Android: ui/accounts/AccountsCommon.kt,
 * components/AccountIcons.kt AccountTypeIcon, Labels.kt accountSubtitleUnlessName).
 */
import type { Account, AccountType } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { CircleIcon } from '@/ui/components/Cards';
import { accountIcon, accountSubtitle } from '@/ui/components/labels';

/** Liability direction: "dlužím" / "dluží mi" ([long]: "Dlužím já" / "Dluží mi někdo"); null when unknown. */
export function liabilityDirectionLabel(direction: string | null | undefined, long = false): string | null {
  // Firefly III: debit = "I owe this debt to somebody else", credit = "I am owed this debt".
  switch (direction?.toLowerCase()) {
    case 'debit':
      return t(long ? 'accounts_direction_debit_long' : 'accounts_direction_debit_short');
    case 'credit':
      return t(long ? 'accounts_direction_credit_long' : 'accounts_direction_credit_short');
    default:
      return null;
  }
}

/**
 * Most specific kind of the account: asset role ("Spořicí účet"), liability type with direction
 * ("Hypotéka · dlužím"), otherwise the account type ("Výdajový účet").
 */
export function accountKindText(account: Account): string {
  const base = accountSubtitle(account);
  if (account.type !== 'LIABILITY') return base;
  const direction = liabilityDirectionLabel(account.liabilityDirection);
  return direction ? `${base} · ${direction}` : base;
}

/** The role or type, unless it only repeats the account's name. */
export function accountSubtitleUnlessName(account: Account): string | null {
  const subtitle = accountSubtitle(account);
  return subtitle.toLowerCase() === account.name.trim().toLowerCase() ? null : subtitle;
}

/** Account icon in a circle: tertiary container for liabilities, secondary container for the rest. */
export function AccountTypeIcon({ type, role, liabilityType, size = 40 }: { type: AccountType; role?: string | null; liabilityType?: string | null; size?: number }) {
  const liability = type === 'LIABILITY';
  return (
    <CircleIcon
      icon={accountIcon(type, role, liabilityType)}
      size={size}
      background={liability ? 'var(--tertiary-container)' : 'var(--secondary-container)'}
      color={liability ? 'var(--on-tertiary-container)' : 'var(--on-secondary-container)'}
    />
  );
}
