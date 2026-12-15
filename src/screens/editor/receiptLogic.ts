/*
 * Pure logic of receipt scanning in the transaction editor (Android: ui/editor/ReceiptLogic.kt and the receipt parts
 * of AttachmentLogic.kt): filling the form from a ReceiptScan, the counterparty match, the currency check, what the
 * AI can read and the messages for scan errors. Undo restores the form the editor kept from before the scan
 * ([withReceipt] never changes the form it is called on).
 */
import { AiError, type ReceiptScan } from '@/domain/ai';
import type { AccountSuggestion, TransactionType } from '@/domain/models';
import { formatAmountPlain } from '@/format/money';
import { t } from '@/i18n/i18n';
import type { LocalDate } from '@/lib/dates';
import {
  API_TYPE_EXPENSE, API_TYPE_REVENUE, accountField, accountFieldOfSuggestion, fieldKey, type AccountField, type EditorForm, type FieldKey,
} from './editorLogic';

/** Long edge of the photo sent to the AI (and attached as the receipt), as on Android. */
export const RECEIPT_MAX_EDGE = 1600;

/** What the AI filled the form from: a receipt (or an attachment) or a sentence ("Zadat větou"). */
export type AiFillSource = 'RECEIPT' | 'SENTENCE';

/** What the editor shows after a receipt or a sentence was read into the form. */
export interface ReceiptResult {
  /** Warnings of the AI validation (e.g. the items do not add up to the total), in the UI language. */
  warnings: string[];
  /** Currency on the receipt (or named in the sentence) when it differs from the account currency. */
  receiptCurrency: string | null;
  accountCurrency: string | null;
  /** The form before the fill can be restored ("Vrátit"). */
  canUndo: boolean;
  /** Decides the card's title ("Vyplněno z účtenky" / "Vyplněno z věty"). */
  source: AiFillSource;
  /** Tags the AI proposed that do not exist yet; they were not added (Firefly III would create them). */
  skippedTags: string[];
  /** Sentence in [receiptCurrency]: its amount was put into the foreign amount and the amount was left empty. */
  foreignFilled: boolean;
}

/** A picked file that could not be read or converted (Android: IOException, SecurityException). */
export class ReceiptFileError extends Error {
  constructor(message = 'The file could not be read') {
    super(message);
    this.name = 'ReceiptFileError';
  }
}

// ---- What the AI can read ----

export type ScannableKind = 'IMAGE' | 'PDF';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'avif']);

/**
 * An image (sent as a downscaled JPEG) or a PDF; null for anything else (Word, Excel, text). A missing or generic MIME
 * type falls back to the extension of [fileName].
 */
export function scannableKind(mime: string | null | undefined, fileName?: string | null): ScannableKind | null {
  const type = (mime ?? '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('image/')) return type === 'image/svg+xml' ? null : 'IMAGE';
  if (type === 'application/pdf' || type === 'application/x-pdf') return 'PDF';
  if (type && type !== 'application/octet-stream') return null;
  const name = (fileName ?? '').trim();
  const dot = name.lastIndexOf('.');
  const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (IMAGE_EXTENSIONS.has(extension)) return 'IMAGE';
  if (extension === 'pdf') return 'PDF';
  return null;
}

/** Name of the scanned receipt's photo, e.g. "uctenka-20261210.jpg" (as on Android). */
export const receiptAttachmentName = (date: LocalDate) => `uctenka-${date.replace(/-/g, '')}.jpg`;

/** Width and height of an image of [width] × [height] whose long edge is at most [maxEdge] (never enlarged). */
export function scaledSize(width: number, height: number, maxEdge: number = RECEIPT_MAX_EDGE): { width: number; height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longEdge = Math.max(w, h);
  if (longEdge <= maxEdge) return { width: w, height: h };
  const factor = maxEdge / longEdge;
  return { width: Math.max(1, Math.round(w * factor)), height: Math.max(1, Math.round(h * factor)) };
}

// ---- Filling the form ----

/**
 * API display type of the counterparty a receipt merchant becomes: the destination (expense account) of a withdrawal,
 * the source (revenue account) of a deposit; null for types without a counterparty.
 */
export function receiptCounterpartyType(type: TransactionType): string | null {
  switch (type) {
    case 'WITHDRAWAL':
      return API_TYPE_EXPENSE;
    case 'DEPOSIT':
      return API_TYPE_REVENUE;
    default:
      return null;
  }
}

/**
 * The counterparty for [merchant]: an existing account from [suggestions] whose name equals the merchant (exactly,
 * else ignoring case) with its id, otherwise the merchant as free text (the server finds or creates the account).
 * Null when there is no merchant.
 */
export function receiptCounterparty(merchant: string | null | undefined, suggestions: AccountSuggestion[]): AccountField | null {
  const name = merchant?.trim();
  if (!name) return null;
  const match =
    suggestions.find((s) => s.name.trim() === name) ?? suggestions.find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
  return match ? accountFieldOfSuggestion(match) : accountField({ text: name });
}

/**
 * [counterparty] as it can be used in a form whose counterparty is of [counterpartyType]: a picked account of another
 * type (the form's type was switched meanwhile) only by its name. Null when there is no counterparty.
 */
export function fittingCounterparty(counterparty: AccountField | null, counterpartyType: string | null): AccountField | null {
  if (counterparty === null || (counterparty.id === null && counterparty.text.trim() === '')) return null;
  if (counterparty.type === null || counterparty.type.toLowerCase() === counterpartyType?.toLowerCase()) return counterparty;
  return accountField({ text: counterparty.text });
}

/**
 * [existing] notes plus [addition] after an empty line. Nothing is added when [addition] is blank or already part of
 * the notes (the same receipt read twice).
 */
export function appendNotes(existing: string, addition: string | null | undefined): string {
  const add = addition?.trim() ?? '';
  if (!add) return existing;
  const current = existing.trimEnd();
  if (!current) return add;
  if (current.includes(add)) return existing;
  return `${current}\n\n${add}`;
}

/**
 * The form after a receipt was read. Fills the first split (the only one of a simple transaction): amount = total,
 * description = the scan's description or the merchant, counterparty (withdrawal destination, deposit source),
 * category, and the receipt items appended to the notes. The date becomes the receipt date; the time of day stays.
 * Values the receipt does not have leave the form as it was. [amountDecimals] are the transaction currency's.
 */
export function withReceipt(form: EditorForm, scan: ReceiptScan, counterparty: AccountField | null, amountDecimals: number): EditorForm {
  const first = form.splits[0];
  const total = scan.total ? scan.total.abs() : null;
  const amount = total !== null && total.gt(0) ? total : null;
  const description = scan.description?.trim() || scan.merchant?.trim() || null;
  const counterpartyType = receiptCounterpartyType(form.type);
  const fitting = fittingCounterparty(counterparty, counterpartyType);
  const filled = {
    ...first,
    amount: amount !== null ? formatAmountPlain(amount, amountDecimals) : first.amount,
    description: description ?? first.description,
    counterparty: counterpartyType !== null && fitting !== null ? fitting : first.counterparty,
    category: scan.categoryName?.trim() || first.category,
    notes: appendNotes(first.notes, scan.notes),
  };
  return { ...form, date: scan.date ?? form.date, splits: [filled, ...form.splits.slice(1)] };
}

/** Fields [withReceipt] can change; their server errors are dropped after a scan. */
export function receiptFilledFields(splitKey: number): FieldKey[] {
  return [
    fieldKey('DATE'),
    fieldKey('AMOUNT', splitKey),
    fieldKey('DESCRIPTION', splitKey),
    fieldKey('COUNTERPARTY', splitKey),
    fieldKey('CATEGORY', splitKey),
    fieldKey('NOTES', splitKey),
  ];
}

/**
 * The receipt's currency code when it is a different currency than [accountCurrency] (the amount is not converted,
 * the user is warned). Null when they match or one of them is unknown.
 */
export function receiptCurrencyMismatch(receiptCurrency: string | null | undefined, accountCurrency: string | null | undefined): string | null {
  const receipt = receiptCurrency?.trim().toUpperCase() ?? '';
  if (receipt.length !== 3) return null;
  const account = accountCurrency?.trim();
  if (!account) return null;
  return receipt.toLowerCase() === account.toLowerCase() ? null : receipt;
}

/** The trimmed, distinct, non-blank warnings. */
export const cleanWarnings = (warnings: string[]) => [...new Set(warnings.map((w) => w.trim()).filter((w) => w.length > 0))];

/** What the result card shows after [scan] was applied to a transaction in [accountCurrency]. */
export function receiptResultOf(scan: ReceiptScan, accountCurrency: string | null): ReceiptResult {
  return {
    warnings: cleanWarnings(scan.warnings),
    receiptCurrency: receiptCurrencyMismatch(scan.currencyCode, accountCurrency),
    accountCurrency,
    canUndo: true,
    source: 'RECEIPT',
    skippedTags: [],
    foreignFilled: false,
  };
}

// ---- Messages ----

/**
 * The message for a failed receipt scan: [AiError] by kind, an unreadable file, anything else. [storageMessage] gives
 * the text for a browser that cannot keep the AI settings (the AI layer words it for the web).
 */
export function receiptErrorMessage(error: unknown, storageMessage?: (e: AiError) => string): string {
  if (error instanceof AiError) {
    switch (error.kind) {
      case 'notConfigured':
        return t('editor_receipt_error_not_configured');
      case 'invalidKey':
        return t('editor_receipt_error_invalid_key');
      case 'permissionDenied':
        return t('editor_receipt_error_permission');
      case 'quotaExceeded':
        return t('editor_receipt_error_quota');
      case 'modelNotFound':
        return t('editor_receipt_error_model');
      case 'blocked':
        return t('editor_receipt_error_blocked');
      case 'unreadable': {
        // The AI layer's reason (truncated answer, not a receipt, file too large) says more than a generic text.
        const detail = error.message?.trim();
        return detail ? t('editor_receipt_error_unreadable_detail', detail) : t('editor_receipt_error_unreadable');
      }
      case 'network':
        return t('editor_receipt_error_network');
      case 'server':
        // Code 0: a 2xx answer that was not a Gemini response (e.g. a captive portal page), no HTTP error.
        return error.code > 0 ? t('editor_receipt_error_server', error.code) : t('editor_receipt_error_server_unknown');
      case 'storage':
        return storageMessage ? storageMessage(error) : t('editor_receipt_error_storage');
    }
  }
  if (error instanceof ReceiptFileError) return t('editor_receipt_error_photo');
  return t('editor_receipt_error_generic');
}
