/*
 * Pure logic of "Zadat větou" in the transaction editor (Android: ui/editor/SentenceLogic.kt): the names sent with the
 * sentence, filling the form from a ParsedTransaction, the result card, the browser's speech recognition errors and
 * the error messages. Undo restores the form the editor kept from before the fill ([withParsedSentence] never changes
 * the form it is called on), exactly as for receipts.
 */
import { AiError, type ParsedTransaction, type TransactionParseContext } from '@/domain/ai';
import type { Account, Currency, Suggestion, TransactionType } from '@/domain/models';
import { formatAmountPlain } from '@/format/money';
import { t } from '@/i18n/i18n';
import type { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';
import {
  EDITABLE_TYPES, accountField, fieldKey, isFullyEditable, isTransferCompatible, matching, mergeTags, withType, type AccountField,
  type EditorForm, type FieldKey,
} from './editorLogic';
import {
  cleanWarnings, fittingCounterparty, receiptCounterpartyType, receiptCurrencyMismatch, receiptErrorMessage, type ReceiptResult,
} from './receiptLogic';

/**
 * Longest sentence sent to the AI: a typed one is short, but a pasted text message or e-mail must fit too (as on
 * Android).
 */
export const MAX_SENTENCE_LENGTH = 2000;

/** Tags of one sentence looked up on the server (each is one autocomplete call). */
export const MAX_SENTENCE_TAGS = 5;

/** One sentence: line breaks would only confuse the AI. */
export const cleanSentence = (text: string) => text.replace(/[\r\n]/g, ' ');

export const isSentenceTooLong = (sentence: string) => sentence.trim().length > MAX_SENTENCE_LENGTH;

/**
 * Language of the speech recognition (BCP 47): the UI language; for English the browser's own English variant
 * (en-GB, en-US, ...) when it has one.
 */
export function speechLanguageTag(uiLanguage: 'cs' | 'en', browserLanguages: readonly string[] = []): string {
  if (uiLanguage === 'cs') return 'cs-CZ';
  return browserLanguages.find((l) => /^en-[a-z]{2}$/i.test(l)) ?? 'en-US';
}

// ---- Context sent with the sentence ----

/** The user's own accounts a sentence may name: active asset and liability accounts, in the given order. */
export function ownSentenceAccounts(accounts: Account[]): Account[] {
  const seen = new Set<string>();
  return accounts.filter((a) => {
    if (!a.active || !a.name.trim() || (a.type !== 'ASSET' && a.type !== 'LIABILITY') || seen.has(a.id)) return false;
    seen.add(a.id);
    return true;
  });
}

const cleanNames = (names: string[]) => [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))];

/**
 * What is sent with the sentence (names only). [ownAccounts] are the active own accounts ([ownSentenceAccounts]); the
 * default account is the first of [preferredAccountIds] that is one of them (the account already in the form, then
 * the account from the URL, then the default account from the settings).
 */
export function sentenceParseContext(
  today: LocalDate,
  ownAccounts: Account[],
  categories: string[],
  budgets: Suggestion[],
  preferredAccountIds: (string | null | undefined)[],
  currencyCode: string | null | undefined,
): TransactionParseContext {
  let preferred: Account | null = null;
  for (const id of preferredAccountIds) {
    if (!id) continue;
    preferred = ownAccounts.find((a) => a.id === id) ?? null;
    if (preferred) break;
  }
  return {
    today,
    accounts: cleanNames(ownAccounts.map((a) => a.name)),
    categories: cleanNames(categories),
    budgets: cleanNames(budgets.filter((b) => b.id !== null).map((b) => b.name)),
    defaultAccount: preferred?.name.trim() || null,
    currencyCode: currencyCode?.trim() || null,
  };
}

// ---- Filling the form ----

/** The editor type of the AI's "withdrawal" / "deposit" / "transfer"; null when missing or anything else. */
export function parsedTransactionType(type: string | null | undefined): TransactionType | null {
  const wanted = type?.trim().toUpperCase();
  return EDITABLE_TYPES.find((x) => x === wanted) ?? null;
}

/** The own account named [name] (exactly, else ignoring case), or null. */
export function matchOwnAccount(name: string | null | undefined, accounts: AccountField[]): AccountField | null {
  return name ? matching(accounts, name, (a) => a.text) : null;
}

/** Tags the AI proposed, split into existing ones ([kept], with their stored spelling) and unknown ones ([skipped]). */
export interface SentenceTags {
  kept: string[];
  skipped: string[];
}

const hasIgnoringCase = (list: string[], value: string) => list.some((x) => x.toLowerCase() === value.toLowerCase());

/**
 * Keeps only the proposed tags that already exist in [existing] (exactly, else ignoring case, with the existing
 * spelling). Unknown tags are skipped: Firefly III would create them on save without the user noticing.
 */
export function matchSentenceTags(proposed: string[], existing: Iterable<string>): SentenceTags {
  const existingList = [...existing];
  const kept: string[] = [];
  const skipped: string[] = [];
  for (const tag of proposed.map((x) => x.trim()).filter((x) => x.length > 0)) {
    const match = matching(existingList, tag, (x) => x);
    if (match !== null) {
      if (!hasIgnoringCase(kept, match)) kept.push(match);
    } else if (!hasIgnoringCase(skipped, tag)) {
      skipped.push(tag);
    }
  }
  return { kept, skipped };
}

/** The foreign amount a sentence in another currency fills: the formatted amount, its code and known currency. */
interface SentenceForeign {
  amount: string;
  currencyCode: string;
  currency: Currency | null;
}

/**
 * The foreign amount for a sentence amount in [otherCurrency] (null = the account's currency): withdrawals and
 * deposits take any currency; a transfer only its destination's currency when the accounts differ (Firefly III's
 * foreign amount of a transfer is the destination amount). Null when nothing can be filled.
 */
function sentenceForeignAmount(
  type: TransactionType,
  otherCurrency: string | null,
  amount: Big | null,
  asset: AccountField,
  destination: AccountField,
): SentenceForeign | null {
  if (otherCurrency === null || amount === null) return null;
  switch (type) {
    case 'WITHDRAWAL':
    case 'DEPOSIT':
      return { amount: formatAmountPlain(amount, 2), currencyCode: otherCurrency, currency: null };
    case 'TRANSFER': {
      const source = asset.currency;
      if (!source) return null;
      const target = destination.currency;
      if (!target || target.code.toLowerCase() !== otherCurrency.toLowerCase()) return null;
      if (target.code.toLowerCase() === source.code.toLowerCase()) return null;
      return { amount: formatAmountPlain(amount, target.decimals), currencyCode: target.code, currency: target };
    }
    default:
      return null;
  }
}

/**
 * The form after a sentence was read. Switches the type first ([withType] clears what does not fit), then fills:
 * the own account(s) resolved by name from [ownAccounts] (withdrawal: source; deposit: destination, which the AI may
 * also return as its source; transfer: source and destination, the destination only when it can receive a transfer
 * from the source), the date (the time of day stays), and in the first split the amount (in the own account's
 * currency, else [fallbackCurrency]; an amount in another currency named by the sentence goes into the foreign amount
 * and the amount is left empty), the description (else the counterparty's name), the counterparty (withdrawal
 * destination, deposit source; a picked account of the wrong type is used by name only), the category (only a name
 * from [categories]), the budget (withdrawals only, a name from [budgets]) and the [tags] (already matched to existing
 * ones). Values the sentence does not have leave the form as it was.
 */
export function withParsedSentence(
  form: EditorForm,
  parsed: ParsedTransaction,
  ownAccounts: AccountField[],
  counterparty: AccountField | null,
  categories: Iterable<string>,
  budgets: Suggestion[],
  tags: string[],
  fallbackCurrency: Currency | null,
): EditorForm {
  if (!isFullyEditable(form)) return form;
  const parsedType = parsedTransactionType(parsed.type);
  const typed = parsedType !== null ? withType(form, parsedType) : form;
  const type = typed.type;
  let asset = typed.asset;
  let destination = typed.destination;
  switch (type) {
    case 'WITHDRAWAL': {
      const own = matchOwnAccount(parsed.sourceAccount, ownAccounts);
      if (own) asset = own;
      break;
    }
    case 'DEPOSIT': {
      const own = matchOwnAccount(parsed.destinationAccount, ownAccounts) ?? matchOwnAccount(parsed.sourceAccount, ownAccounts);
      if (own) asset = own;
      break;
    }
    case 'TRANSFER': {
      const source = matchOwnAccount(parsed.sourceAccount, ownAccounts);
      if (source) asset = source;
      const target = matchOwnAccount(parsed.destinationAccount, ownAccounts);
      if (target) destination = target;
      // Same account twice, or asset -> liability: the user picks the destination.
      if (!isTransferCompatible(asset, destination)) destination = accountField();
      break;
    }
    default:
      break;
  }

  const first = typed.splits[0];
  const currency = asset.currency ?? fallbackCurrency;
  const abs = parsed.amount ? parsed.amount.abs() : null;
  const amount = abs !== null && abs.gt(0) ? abs : null;
  // "oběd 20 eur z ČSOB" on a CZK account: the 20 is not a CZK amount. It goes into the foreign amount (for a transfer
  // only when it is the destination's currency) and the amount stays empty, so saving asks for it.
  const otherCurrency = receiptCurrencyMismatch(parsed.currencyCode, currency?.code);
  const foreign = sentenceForeignAmount(type, otherCurrency, amount, asset, destination);
  const counterpartyType = receiptCounterpartyType(type);
  const fitting = counterpartyType !== null ? fittingCounterparty(counterparty, counterpartyType) : null;
  const description = parsed.description?.trim() || fitting?.text.trim() || parsed.counterparty?.trim() || null;
  const category = parsed.category ? matching(categories, parsed.category, (x) => x) : null;
  const budget =
    type === 'WITHDRAWAL' && parsed.budget
      ? matching(
          budgets.filter((b) => b.id !== null),
          parsed.budget,
          (b) => b.name,
        )
      : null;
  const filled = {
    ...first,
    amount: amount !== null ? (otherCurrency !== null ? '' : formatAmountPlain(amount, currency?.decimals ?? 2)) : first.amount,
    foreignAmount: foreign?.amount ?? first.foreignAmount,
    foreignCurrencyCode: foreign?.currencyCode ?? first.foreignCurrencyCode,
    knownForeignCurrency: foreign ? foreign.currency : first.knownForeignCurrency,
    description: description ?? first.description,
    counterparty: fitting ?? first.counterparty,
    category: category ?? first.category,
    budgetId: budget ? budget.id : first.budgetId,
    budgetName: budget ? budget.name : first.budgetName,
    tags: mergeTags(first.tags, tags),
  };
  return { ...typed, asset, destination, date: parsed.date ?? typed.date, splits: [filled, ...typed.splits.slice(1)] };
}

/** Fields [withParsedSentence] can change; their server errors are dropped after a fill. */
export function sentenceFilledFields(splitKey: number): FieldKey[] {
  return [
    fieldKey('ASSET'),
    fieldKey('DESTINATION'),
    fieldKey('DATE'),
    fieldKey('AMOUNT', splitKey),
    fieldKey('DESCRIPTION', splitKey),
    fieldKey('COUNTERPARTY', splitKey),
    fieldKey('CATEGORY', splitKey),
    fieldKey('BUDGET', splitKey),
    fieldKey('TAGS', splitKey),
    // A type switch can drop the foreign amount as well.
    fieldKey('FOREIGN_AMOUNT', splitKey),
    fieldKey('FOREIGN_CURRENCY', splitKey),
  ];
}

/**
 * What the result card shows after a sentence was applied to [form] ([skippedTags]: unknown tags left out). A currency
 * named in the sentence is compared with the currency of the form's own account (else [fallbackCurrency], as in
 * [withParsedSentence]); [ReceiptResult.foreignFilled] says whether the amount went into the foreign amount.
 */
export function sentenceResultOf(parsed: ParsedTransaction, skippedTags: string[], form: EditorForm, fallbackCurrency: Currency | null): ReceiptResult {
  const accountCurrency = (form.asset.currency ?? fallbackCurrency)?.code ?? null;
  const otherCurrency = receiptCurrencyMismatch(parsed.currencyCode, accountCurrency);
  const first = form.splits[0];
  return {
    warnings: cleanWarnings(parsed.warnings),
    receiptCurrency: otherCurrency,
    accountCurrency: otherCurrency !== null ? accountCurrency : null,
    canUndo: true,
    source: 'SENTENCE',
    skippedTags,
    foreignFilled: otherCurrency !== null && first.foreignAmount.trim() !== '' && first.foreignCurrencyCode.toLowerCase() === otherCurrency.toLowerCase(),
  };
}

// ---- Speech recognition (Web Speech API) ----

/**
 * The text key for an `error` of the browser's SpeechRecognition, or null when nothing is shown (the user stopped it).
 * The transcript itself goes into the text field, never straight to the AI.
 */
export function voiceErrorKey(code: string): string | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'no-speech':
    case 'no-match':
      return 'editor_voice_no_match';
    case 'network':
      return 'editor_voice_network';
    case 'audio-capture':
      return 'editor_voice_audio';
    case 'not-allowed':
    case 'service-not-allowed':
      return 'web_editor_voice_denied';
    default:
      return 'editor_voice_failed';
  }
}

/** The best transcript of a recognition result list (best alternative first), or null when nothing was heard. */
export function bestTranscript(alternatives: string[]): string | null {
  return alternatives.map((x) => x.trim()).find((x) => x.length > 0) ?? null;
}

/**
 * The text-entry consent for the web: the Android notice ([androidText], paragraphs separated by an empty line) with
 * its second paragraph (the phone's speech recognizer) replaced by [voiceParagraph] (the browser's speech service).
 */
export function webTextConsentText(androidText: string, voiceParagraph: string): string {
  const paragraphs = androidText.split('\n\n');
  if (paragraphs.length < 3) return `${androidText}\n\n${voiceParagraph}`;
  paragraphs[1] = voiceParagraph;
  return paragraphs.join('\n\n');
}

// ---- Messages ----

/**
 * The message for a failed sentence fill. Key, quota, model, network, server and storage problems read the same as
 * for receipts; the rest speaks of the sentence.
 */
export function sentenceErrorMessage(error: unknown, storageMessage?: (e: AiError) => string): string {
  if (error instanceof AiError) {
    switch (error.kind) {
      case 'notConfigured':
        return t('editor_sentence_error_not_configured');
      case 'blocked':
        return t('editor_sentence_error_blocked');
      case 'unreadable': {
        const detail = error.message?.trim();
        return detail ? t('editor_receipt_error_unreadable_detail', detail) : t('editor_sentence_error_unreadable');
      }
      default:
        return receiptErrorMessage(error, storageMessage);
    }
  }
  return t('editor_sentence_error_generic');
}
