/*
 * A template row and the name dialog (Android: ui/templates/TemplateItems.kt), shared by the Templates screen and the
 * editor's "Šablony" sheet. The name dialog is also meant for "Uložit jako šablonu" in the transaction detail.
 */
import { useState, type ReactNode } from 'react';
import type { Currency } from '@/domain/models';
import { formatMaskedMoney, formatMoney } from '@/format/money';
import { t } from '@/i18n/i18n';
import { Button } from '@/ui/components/Buttons';
import { CircleIcon } from '@/ui/components/Cards';
import { Dialog } from '@/ui/components/Dialogs';
import { TextField } from '@/ui/components/Fields';
import { containerForType, useHideAmounts } from '@/ui/components/Money';
import { transactionTypeIcon } from '@/ui/components/labels';
import { MAX_TEMPLATE_NAME_LENGTH, type TransactionTemplate } from './templateStore';

/** The amount of [template] as text ("450,00 Kč"), masked with hidden amounts; null without an amount. */
export function templateAmountText(template: TransactionTemplate, hidden: boolean): string | null {
  if (template.amount === null) return null;
  // The decimals come from the stored amount; without a stored symbol the code stands in for it.
  const currency: Currency | null = template.currencyCode
    ? { id: '', code: template.currencyCode, symbol: template.currencySymbol ?? '', decimals: Math.min(8, Math.max(0, template.amountDecimals)), name: template.currencyCode }
    : null;
  if (hidden) return formatMaskedMoney(currency);
  return currency ? formatMoney(template.amount, currency) : null;
}

/** One template in a list: the type icon, the name, the description and the amount; [trailing] for actions. */
export function TemplateListRow({ template, onClick, trailing }: { template: TransactionTemplate; onClick?: () => void; trailing?: ReactNode }) {
  const hidden = useHideAmounts();
  const colors = containerForType(template.type);
  const details = [template.description.trim() && template.description !== template.name ? template.description : null, templateAmountText(template, hidden) ?? t('templates_no_amount')]
    .filter(Boolean)
    .join(' · ');
  const content = (
    <>
      <CircleIcon icon={transactionTypeIcon(template.type)} background={colors.background} color={colors.color} />
      <span className="lp-list-item-text">
        <span className="lp-list-item-headline title-medium">{template.name}</span>
        <span className="lp-list-item-supporting">{details}</span>
      </span>
    </>
  );
  return (
    <div className="lp-list-item plain" style={{ padding: 0, gap: 0 }}>
      {onClick ? (
        <button type="button" className="lp-list-item plain grow" style={{ cursor: 'pointer' }} onClick={onClick}>
          {content}
        </button>
      ) : (
        <div className="lp-list-item plain grow">{content}</div>
      )}
      {trailing}
    </div>
  );
}

/** Asks for a template name ([initial] preselected): saving a template ([text] explains what it keeps) or renaming one. */
export function TemplateNameDialog({ title, initial, onConfirm, onDismiss, text }: { title: string; initial: string; onConfirm: (name: string) => void; onDismiss: () => void; text?: string }) {
  const [name, setName] = useState(initial.slice(0, MAX_TEMPLATE_NAME_LENGTH));
  const valid = name.trim() !== '';
  return (
    <Dialog
      title={title}
      onDismiss={onDismiss}
      narrow
      form
      actions={
        <>
          <Button variant="text" onClick={onDismiss}>
            {t('common_cancel')}
          </Button>
          <Button variant="text" disabled={!valid} onClick={() => onConfirm(name.trim())}>
            {t('common_save')}
          </Button>
        </>
      }
    >
      <div className="stack gap-12">
        {text ? <div className="body-medium">{text}</div> : null}
        <TextField
          label={t('templates_name_label')}
          value={name}
          onChange={(v) => setName(v.slice(0, MAX_TEMPLATE_NAME_LENGTH))}
          maxLength={MAX_TEMPLATE_NAME_LENGTH}
          autoCapitalize="sentences"
          labelBackground="var(--surface-container-high)"
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && valid) {
              e.preventDefault();
              onConfirm(name.trim());
            }
          }}
        />
      </div>
    </Dialog>
  );
}
