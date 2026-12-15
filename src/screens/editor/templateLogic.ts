/*
 * Filling the editor from a transaction template (Android: ui/editor/TemplateLogic.kt and the ViewModel's
 * resolveTemplate): what the template's ids still point to on the server, and the form filled from it.
 */
import { isFireflyError } from '@/domain/errors';
import type { Currency, Suggestion } from '@/domain/models';
import type { FireflyRepository } from '@/domain/repository';
import { formatAmountPlain } from '@/format/money';
import type { LocalDate } from '@/lib/dates';
import type { TransactionTemplate } from '@/screens/templates/templateStore';
import {
  API_TYPE_ASSET, accountField, accountFieldOf, fieldKey, isFullyEditable, isSplitForm, withType, type AccountField, type EditorForm, type FieldKey,
} from './editorLogic';

/**
 * A [template] with what its ids still point to. [asset] is the own account, [other] the counterparty (a picked
 * account, or its name only when the account is gone) or the transfer destination, [category] the existing category's
 * name and [budget] the existing active budget; null = the template has none, or it no longer exists ([missing] then
 * says so). [tags] null = all of the template's tags (not checked).
 */
export interface ResolvedTemplate {
  template: TransactionTemplate;
  asset: AccountField | null;
  other: AccountField | null;
  category: string | null;
  budget: Suggestion | null;
  tags: string[] | null;
  missing: boolean;
}

/**
 * The form filled from [resolved]: the type, the own account (kept as it was when the template's is gone), the
 * counterparty or transfer destination, description, category, budget, tags and notes. The amount is filled only when
 * the field is still empty and the template's currency is the own account's ([primaryCurrency] until an account is
 * known). Date and time stay. Only for a single split.
 */
export function withTemplate(form: EditorForm, resolved: ResolvedTemplate, primaryCurrency: Currency | null): EditorForm {
  if (isSplitForm(form) || !isFullyEditable(form)) return form;
  const template = resolved.template;
  const typed = withType(form, template.type);
  const asset = resolved.asset ?? typed.asset;
  const currency = asset.currency ?? primaryCurrency;
  const first = typed.splits[0];
  const amount =
    template.amount !== null && !first.amount.trim() && currency !== null && currency.code.toLowerCase() === (template.currencyCode ?? '').toLowerCase()
      ? formatAmountPlain(template.amount, currency.decimals)
      : null;
  const transfer = template.type === 'TRANSFER';
  const withdrawal = template.type === 'WITHDRAWAL';
  const filled = {
    ...first,
    amount: amount ?? first.amount,
    description: template.description.trim() ? template.description : first.description,
    counterparty: transfer ? accountField() : (resolved.other ?? accountField()),
    category: resolved.category ?? '',
    budgetId: withdrawal ? (resolved.budget?.id ?? null) : null,
    budgetName: withdrawal ? (resolved.budget?.name ?? null) : null,
    tags: resolved.tags ?? [...template.tags],
    tagInput: '',
    notes: template.notes ?? '',
    subscriptionId: null,
    subscriptionName: null,
  };
  return {
    ...typed,
    asset,
    destination: transfer ? (resolved.other ?? typed.destination) : accountField(),
    splits: [filled],
  };
}

/** Fields withTemplate can change; their server errors are dropped after it. */
export function templateFilledFields(splitKey: number): FieldKey[] {
  return [
    fieldKey('ASSET'),
    fieldKey('DESTINATION'),
    ...(['AMOUNT', 'DESCRIPTION', 'COUNTERPARTY', 'CATEGORY', 'BUDGET', 'TAGS', 'NOTES'] as const).map((f) => fieldKey(f, splitKey)),
  ];
}

type Lookups = Pick<FireflyRepository, 'account' | 'autocompleteCategories' | 'budgets' | 'tags'>;

const isNotFound = (e: unknown) => isFireflyError(e) && e.kind === 'notFound';

/** [find]'s answer; [fallback] when the server cannot be asked (offline, an error). */
async function lookup<T>(fallback: T, find: () => Promise<T | null>): Promise<T | null> {
  try {
    return await find();
  } catch {
    return fallback;
  }
}

/**
 * The active asset or liability account [id]; null when it was deleted or is inactive. When the server cannot be
 * asked, the stored account ([name]) is kept.
 */
async function ownAccount(repo: Lookups, id: string, name: string | null): Promise<AccountField | null> {
  try {
    const account = await repo.account(id);
    return account.active && (account.type === 'ASSET' || account.type === 'LIABILITY') ? accountFieldOf(account) : null;
  } catch (e) {
    if (isNotFound(e)) return null;
    return name !== null ? accountField({ text: name, id, type: API_TYPE_ASSET }) : null;
  }
}

/** The counterparty and whether it is gone (kept by name only: the server will create it again). */
async function counterpartyOf(repo: Lookups, template: TransactionTemplate): Promise<{ field: AccountField; gone: boolean } | null> {
  const name = template.otherAccountName?.trim() ? template.otherAccountName : null;
  const id = template.otherAccountId;
  if (id === null) return name !== null ? { field: accountField({ text: name }), gone: false } : null;
  try {
    const account = await repo.account(id);
    if (account.active) return { field: accountFieldOf(account), gone: false };
    return name !== null ? { field: accountField({ text: name }), gone: true } : null;
  } catch (e) {
    if (isNotFound(e)) return name !== null ? { field: accountField({ text: name }), gone: true } : null;
    return name !== null ? { field: accountField({ text: name, id }), gone: false } : null;
  }
}

/**
 * What [template]'s ids and names still point to. Saving by name makes the server create what does not exist, so
 * everything is checked: the own accounts (active asset or liability accounts), the counterparty, the category, the
 * active budget (by id: it may have been renamed) and the tags; what no longer exists is left out and [missing] says
 * so. When the server cannot be asked, the stored values are kept.
 */
export async function resolveTemplate(repo: Lookups, template: TransactionTemplate, today: LocalDate): Promise<ResolvedTemplate> {
  let missing = false;
  let asset: AccountField | null = null;
  if (template.assetAccountId !== null) {
    asset = await ownAccount(repo, template.assetAccountId, template.assetAccountName);
    if (asset === null) missing = true;
  }
  let other: AccountField | null = null;
  if (template.type === 'TRANSFER') {
    if (template.otherAccountId !== null) {
      other = await ownAccount(repo, template.otherAccountId, template.otherAccountName);
      if (other === null) missing = true;
    }
  } else {
    const found = await counterpartyOf(repo, template);
    if (found?.gone) missing = true;
    other = found?.field ?? null;
  }
  let category: string | null = null;
  if (template.categoryName !== null) {
    const name = template.categoryName;
    category = await lookup(name, async () => (await repo.autocompleteCategories(name)).find((c) => c.name.toLowerCase() === name.toLowerCase())?.name ?? null);
    if (category === null) missing = true;
  }
  let budget: Suggestion | null = null;
  if (template.budgetId !== null && template.type === 'WITHDRAWAL') {
    const id = template.budgetId;
    budget = await lookup<Suggestion>({ id, name: template.budgetName ?? '' }, async () => {
      const b = (await repo.budgets(today, today)).find((x) => x.id === id && x.active);
      return b ? { id: b.id, name: b.name } : null;
    });
    if (budget === null) missing = true;
  }
  let tags: string[] = [];
  if (template.tags.length > 0) {
    tags =
      (await lookup(template.tags, async () => {
        const existing = (await repo.tags()).map((t) => t.name);
        return template.tags.map((tag) => existing.find((e) => e.toLowerCase() === tag.toLowerCase())).filter((t): t is string => t !== undefined);
      })) ?? [];
    if (tags.length < template.tags.length) missing = true;
  }
  return { template, asset, other, category, budget, tags, missing };
}
