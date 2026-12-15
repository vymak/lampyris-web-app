/*
 * Turns a generateContent response into a validated ReceiptScan (Android: ReceiptParser.kt;
 * docs/AI_ATTACHMENTS_NOTES.md, Gemini §4.3, §5). Structured output guarantees JSON syntax, not correct values, so
 * every field is checked; dubious values are dropped with a warning (UI language) instead of failing the whole scan.
 * answerJson() and answerText() are shared by every structured-output request.
 */
import type { JsonObject, ReceiptItem, ReceiptScan } from '@/domain/ai';
import { Big, sum } from '@/lib/decimal';
import { type LocalDate, addDays, addYears, isValidLocalDate, localDate } from '@/lib/dates';
import { t } from '@/i18n/i18n';
import { aiErrors } from './geminiErrors';
import { aiFormat } from './aiFormat';
import { JsonNumber, bigOrNull, booleanOrNull, isJsonObject, parseJsonKeepingNumbers, primitiveContent } from './json';
import type { ReceiptCategories } from './nameChoices';

// User-facing texts (UI language). AiError 'unreadable' carries them as its message, so the UI may show it as is.
export const receiptTexts = {
  unreadableNotReceipt: () => t('aimsg_receipt_not_receipt'),
  unreadableNothing: () => t('aimsg_receipt_nothing'),
  unreadableTruncated: () => t('aimsg_answer_truncated'),
  unreadableFormat: () => t('aimsg_answer_format'),
  unreadableEmpty: () => t('aimsg_answer_empty'),
  warningTotal: () => t('aimsg_receipt_warning_total'),
  warningDateUnreadable: () => t('aimsg_receipt_warning_date_unreadable'),
  warningCurrencyUnreadable: () => t('aimsg_receipt_warning_currency_unreadable'),
  warningLowConfidence: () => t('aimsg_receipt_warning_low_confidence'),
  warningDateRange: (date: string) => t('aimsg_receipt_warning_date_range', date),
  warningSum: (itemsSum: string, total: string) => t('aimsg_receipt_warning_sum', itemsSum, total),
  warningCurrencyDiffers: (receipt: string, expected: string) => t('aimsg_receipt_warning_currency_differs', receipt, expected),
};

/** finishReason values meaning that the answer was blocked (not merely incomplete). */
const BLOCKING_FINISH_REASONS = new Set([
  'SAFETY', 'RECITATION', 'SPII', 'OTHER', 'BLOCKLIST', 'PROHIBITED_CONTENT',
  'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'IMAGE_OTHER',
]);

const LOW_CONFIDENCE = new Big('0.5');
const MAX_MAGNITUDE = new Big('1E12');
const SUM_TOLERANCE = new Big(1);
const ISO_CURRENCY = /^[A-Z]{3}$/;
const CZECH_DATE = /(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/;
const WHITESPACE = /\s+/g;
const MAX_TEXT = 200;
const MAX_DESCRIPTION = 100;
const MAX_ITEMS = 200;

const unexpectedResponse = () => aiErrors.server(0, 'Unexpected response from the Gemini API');

/** A generateContent response as far as the app reads it. */
interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: unknown; thought?: unknown }[] } | null; finishReason?: unknown }[];
  promptFeedback?: { blockReason?: unknown } | null;
}

/** Parses a generateContent body; anything that is not a JSON object -> server error with code 0. */
export function decodeResponse(body: string): GenerateContentResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw unexpectedResponse();
  }
  if (!isJsonObject(parsed)) throw unexpectedResponse();
  const candidates = parsed.candidates;
  if (candidates !== undefined && candidates !== null && !Array.isArray(candidates)) throw unexpectedResponse();
  return parsed as GenerateContentResponse;
}

/**
 * The JSON object the model answered in a generateContent body (shared by every structured-output request). A body
 * that is not a Gemini response -> server error code 0; blocked, truncated, empty or non-JSON answers -> see
 * answerText, unreadable (aimsg_answer_format).
 */
export function answerJson(responseBody: string): JsonObject {
  const json = parseJsonObject(answerText(decodeResponse(responseBody)));
  if (!json) throw aiErrors.unreadable(receiptTexts.unreadableFormat());
  return json;
}

/**
 * The model's answer: all non-thought parts of the first candidate, concatenated (never just parts[0]). Throws
 * blocked for a blocked prompt or answer, unreadable for MAX_TOKENS, other non-STOP endings and an empty answer.
 */
export function answerText(response: GenerateContentResponse): string {
  const blockReason = response.promptFeedback?.blockReason;
  if (typeof blockReason === 'string' && blockReason.trim()) throw aiErrors.blocked(blockReason);
  const candidate = response.candidates?.[0];
  if (!candidate) throw aiErrors.unreadable(receiptTexts.unreadableEmpty());
  const finish = typeof candidate.finishReason === 'string' ? candidate.finishReason : null;
  if (finish !== null && finish !== 'STOP') {
    if (BLOCKING_FINISH_REASONS.has(finish)) throw aiErrors.blocked(finish);
    if (finish === 'MAX_TOKENS') throw aiErrors.unreadable(receiptTexts.unreadableTruncated());
    throw aiErrors.unreadable(receiptTexts.unreadableFormat());
  }
  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter((p) => isJsonObject(p) && p.thought !== true)
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('');
  if (!text.trim()) throw aiErrors.unreadable(receiptTexts.unreadableEmpty());
  return text;
}

/** The JSON object in [text] (numbers kept as JsonNumber); tolerates a Markdown code fence. Null when not an object. */
export function parseJsonObject(text: string): JsonObject | null {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = parseJsonKeepingNumbers(trimmed.slice(start, end + 1));
    return isJsonObject(value) ? value : null;
  } catch {
    return null;
  }
}

export function parseReceipt(responseBody: string, categories: ReceiptCategories, preferredCurrency: string | null, today: LocalDate): ReceiptScan {
  return toScan(answerJson(responseBody), categories, preferredCurrency, today);
}

export function toScan(json: JsonObject, categories: ReceiptCategories, preferredCurrency: string | null, today: LocalDate): ReceiptScan {
  if (booleanOrNull(json.is_receipt) === false) throw aiErrors.unreadable(receiptTexts.unreadableNotReceipt());
  const warnings: string[] = [];

  const merchant = textOrNull(json.merchant, MAX_TEXT);
  const rawTotal = decimalOrNull(json.total);
  const total = rawTotal && rawTotal.gt(0) ? rawTotal : null;
  const items = readItems(json.items);
  const date = readDate(json.date, today, warnings);
  if (merchant === null && total === null && items.length === 0 && date === null) {
    throw aiErrors.unreadable(receiptTexts.unreadableNothing());
  }
  if (total === null) warnings.unshift(receiptTexts.warningTotal());
  const currency = readCurrency(json.currency, preferredCurrency, warnings);

  const itemAmounts = items.map((i) => i.amount).filter((a): a is Big => a !== null && a !== undefined);
  if (total !== null && itemAmounts.length > 0) {
    const itemsSum = sum(itemAmounts);
    if (itemsSum.minus(total).abs().gt(SUM_TOLERANCE)) {
      warnings.push(receiptTexts.warningSum(aiFormat.money(itemsSum, currency), aiFormat.money(total, currency)));
    }
  }

  const confidence = decimalOrNull(json.confidence);
  if (confidence !== null && confidence.lt(LOW_CONFIDENCE)) warnings.push(receiptTexts.warningLowConfidence());

  return {
    merchant,
    date,
    total,
    currencyCode: currency,
    items,
    description: textOrNull(json.description, MAX_DESCRIPTION) ?? merchant?.slice(0, MAX_DESCRIPTION) ?? null,
    categoryName: categories.match(textOrNull(json.category, MAX_TEXT)),
    notes: receiptNotes(items, currency),
    warnings,
  };
}

/** One line per item, e.g. "2× Rohlík … 7,80 Kč" (UI language number format; quantity only when it is not 1). */
export function receiptNotes(items: readonly ReceiptItem[], currency: string | null): string | null {
  if (items.length === 0) return null;
  return items
    .map((item) => {
      let line = '';
      const quantity = item.quantity;
      if (quantity !== null && quantity !== undefined && !quantity.eq(1)) line += `${aiFormat.number(quantity, 0)}× `;
      line += item.name;
      if (item.amount !== null && item.amount !== undefined) line += ` … ${aiFormat.money(item.amount, currency)}`;
      return line;
    })
    .join('\n');
}

/** ISO 4217 code from the model's answer (also "Kč" and "€"), or null. */
export function normalizeCurrency(raw: string | null | undefined): string | null {
  const value = raw?.trim().toUpperCase();
  if (!value) return null;
  if (ISO_CURRENCY.test(value)) return value;
  if (value === 'KČ' || value === 'KC') return 'CZK';
  if (value === '€') return 'EUR';
  return null;
}

function readItems(element: unknown): ReceiptItem[] {
  if (!Array.isArray(element)) return [];
  const items: ReceiptItem[] = [];
  for (const item of element) {
    if (items.length >= MAX_ITEMS) break;
    if (!isJsonObject(item)) continue;
    const name = textOrNull(item.name, MAX_TEXT);
    if (name === null) continue;
    const quantity = decimalOrNull(item.quantity);
    items.push({ name, quantity: quantity && quantity.gt(0) ? quantity : null, amount: decimalOrNull(item.amount) });
  }
  return items;
}

function readDate(element: unknown, today: LocalDate, warnings: string[]): LocalDate | null {
  const raw = textOrNull(element, MAX_TEXT);
  if (raw === null) return null;
  const date = parseReceiptDate(raw);
  if (date === null) {
    warnings.push(receiptTexts.warningDateUnreadable());
    return null;
  }
  if (date < addYears(today, -1) || date > addDays(today, 7)) {
    warnings.push(receiptTexts.warningDateRange(aiFormat.date(date)));
    return null;
  }
  return date;
}

/** "2026-12-08" (also with a time after it) or a Czech "8. 12. 2026"; null for an impossible date. */
export function parseIsoDate(raw: string): LocalDate | null {
  const head = raw.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(head) && isValidLocalDate(head) ? head : null;
}

function parseReceiptDate(raw: string): LocalDate | null {
  const iso = parseIsoDate(raw);
  if (iso) return iso;
  const match = CZECH_DATE.exec(raw);
  if (!match) return null;
  return validDate(Number(match[3]), Number(match[2]), Number(match[1]));
}

/** The date, or null when the day does not exist (Kotlin LocalDate.of throwing). */
export function validDate(year: number, month: number, day: number): LocalDate | null {
  if (!Number.isInteger(year) || year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return null;
  const date = localDate(year, month, day);
  return isValidLocalDate(date) ? date : null;
}

function readCurrency(element: unknown, preferred: string | null, warnings: string[]): string | null {
  const raw = textOrNull(element, MAX_TEXT);
  const code = normalizeCurrency(raw);
  if (raw !== null && code === null) warnings.push(receiptTexts.warningCurrencyUnreadable());
  if (code !== null && preferred !== null && code !== preferred) warnings.push(receiptTexts.warningCurrencyDiffers(code, preferred));
  return code ?? preferred;
}

/** A primitive's text, whitespace collapsed, trimmed, cut to [maxLength]; null when blank or not a primitive. */
export function textOrNull(element: unknown, maxLength: number): string | null {
  const content = primitiveContent(element);
  if (content === null) return null;
  const text = content.replace(WHITESPACE, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

/**
 * A JSON number from its literal text, or a string such as "1 234,50" (never through a double where avoidable).
 * Absurd magnitudes count as unreadable.
 */
function decimalOrNull(element: unknown): Big | null {
  let value: Big | null;
  if (typeof element === 'string') value = parseDecimalText(element);
  else if (element instanceof JsonNumber) value = bigOrNull(element.text);
  else if (typeof element === 'number') value = Number.isFinite(element) ? bigOrNull(String(element)) : null;
  else value = null;
  return value && value.abs().lt(MAX_MAGNITUDE) ? value : null;
}

export function parseDecimalText(text: string): Big | null {
  const cleaned = [...text.replace(/−/g, '-')].filter((c) => /[0-9.,+-]/.test(c)).join('');
  if (!cleaned) return null;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized: string;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? cleaned.replace(/\./g, '').replace(/,/g, '.') : cleaned.replace(/,/g, '');
  } else if (lastComma >= 0) {
    normalized = cleaned.replace(/,/g, '.');
  } else {
    normalized = cleaned;
  }
  return bigOrNull(normalized);
}

