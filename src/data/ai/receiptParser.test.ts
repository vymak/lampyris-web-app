/*
 * Port of the Android ReceiptParserTest and GeminiModelCatalogTest: validation and Czech formatting of a receipt
 * answer, the model picker's filter and order, and the HTTP error mapping.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AiError } from '@/domain/ai';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import { aiFormat } from './aiFormat';
import { fromHttp } from './geminiErrors';
import { parseJsonKeepingNumbers } from './json';
import { FALLBACK_MODELS, type GeminiModelDto, RECOMMENDED_MODEL_ID, isReceiptCapable, receiptModels } from './modelCatalog';
import { ReceiptCategories } from './nameChoices';
import { answerText, parseDecimalText, parseJsonObject, receiptNotes, receiptTexts, toScan } from './receiptParser';
import { NBSP } from './__fixtures__/support';

const TODAY = '2026-12-10';
const categories = new ReceiptCategories(['Potraviny', 'Restaurace a kavárny']);
const scan = (text: string, currency: string | null = 'CZK') =>
  toScan(parseJsonKeepingNumbers(text) as Record<string, unknown>, categories, currency, TODAY);

function thrown(block: () => unknown): AiError {
  try {
    block();
  } catch (e) {
    expect(e).toBeInstanceOf(AiError);
    return e as AiError;
  }
  throw new Error('nothing was thrown');
}

beforeEach(() => setLanguageForTests('cs'));

describe('ReceiptParser', () => {
  it('reads decimal text in Czech and English notation', () => {
    expect(parseDecimalText('1 234,50 Kč')?.eq('1234.50')).toBe(true);
    expect(parseDecimalText('1 234,50')?.eq('1234.50')).toBe(true);
    expect(parseDecimalText('1.234,50')?.eq('1234.50')).toBe(true);
    expect(parseDecimalText('1,234.50')?.eq('1234.50')).toBe(true);
    expect(parseDecimalText('−5,00')?.eq('-5')).toBe(true);
    expect(parseDecimalText('zdarma')).toBeNull();
  });

  it('formats numbers, money and dates in Czech', () => {
    expect(aiFormat.money(new Big('1234.5'), 'CZK')).toBe(`1${NBSP}234,50${NBSP}Kč`);
    expect(aiFormat.money(new Big('1234567'), 'EUR')).toBe(`1${NBSP}234${NBSP}567,00${NBSP}EUR`);
    expect(aiFormat.money(new Big('-0.33'), 'CZK')).toBe(`-0,33${NBSP}Kč`);
    expect(aiFormat.money(new Big('12.5'), null)).toBe('12,50');
    expect(aiFormat.number(new Big('0.456'), 0)).toBe('0,456');
    expect(aiFormat.number(new Big('2.000'), 0)).toBe('2');
    expect(aiFormat.number(new Big('1E+3'), 0).replaceAll(NBSP, '')).toBe('1000');
    expect(aiFormat.date('2026-12-08')).toBe(`8.${NBSP}12.${NBSP}2026`);
  });

  it('joins every non-thought part and ignores the thought summary', () => {
    const response = { candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: '{"a":' }, { text: '1}' }] }, finishReason: 'STOP' }] };
    expect(answerText(response)).toBe('{"a":1}');
  });

  it('treats finish reasons other than STOP as errors', () => {
    const response = (reason: string) => ({ candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: reason }] });
    for (const reason of ['SAFETY', 'SPII', 'RECITATION', 'OTHER', 'PROHIBITED_CONTENT']) {
      const error = thrown(() => answerText(response(reason)));
      expect(error.kind).toBe('blocked');
      expect(error.detail).toBe(reason);
    }
    expect(thrown(() => answerText(response('MAX_TOKENS'))).kind).toBe('unreadable');
    expect(thrown(() => answerText(response('MALFORMED_RESPONSE'))).kind).toBe('unreadable');
    expect(thrown(() => answerText({})).kind).toBe('unreadable');
  });

  it('tolerates a code fence around the JSON', () => {
    expect(parseJsonObject('```json\n{"merchant":"Lidl"}\n```')?.merchant).toBe('Lidl');
    expect(parseJsonObject('[1,2]')).toBeNull();
    expect(parseJsonObject('{broken')).toBeNull();
  });

  it('reads amounts written as strings, Czech dates and a case-insensitive category', () => {
    const result = scan(
      '{"is_receipt":true,"merchant":"Lidl","date":"8. 12. 2026","total":"1 275,50","currency":"Kč","items":[],"description":"  Nákup   potravin – Lidl ","category":"potraviny","confidence":0.9}',
    );
    expect(result.total?.eq('1275.50')).toBe(true);
    expect(scan('{"merchant":"Lidl","total":1E+999999999}').total).toBeNull();
    expect(result.date).toBe('2026-12-08');
    expect(result.currencyCode).toBe('CZK');
    expect(result.description).toBe('Nákup potravin – Lidl');
    expect(result.categoryName).toBe('Potraviny');
    expect(result.notes).toBeNull();
    expect(result.warnings).toEqual([]);
  });

  it('accepts dates from one year back to seven days ahead', () => {
    const dateOf = (date: string) => scan(`{"merchant":"Lidl","date":"${date}","total":10}`);
    expect(dateOf('2026-12-17').date).toBe('2026-12-17');
    expect(dateOf('2025-12-10').date).toBe('2025-12-10');
    const future = dateOf('2026-12-18');
    expect(future.date).toBeNull();
    expect(future.warnings).toEqual([receiptTexts.warningDateRange(`18.${NBSP}12.${NBSP}2026`)]);
    const unreadable = dateOf('31.02.2026');
    expect(unreadable.date).toBeNull();
    expect(unreadable.warnings).toEqual([receiptTexts.warningDateUnreadable()]);
  });

  it('warns about a missing or non-positive total; an empty answer is unreadable', () => {
    const zero = scan('{"merchant":"Lidl","total":0,"items":[{"name":"Taška","quantity":1,"amount":0}]}');
    expect(zero.total).toBeNull();
    expect(zero.warnings).toEqual([receiptTexts.warningTotal()]);
    expect(thrown(() => scan('{"is_receipt":true,"merchant":null,"date":null,"total":null,"items":[],"description":""}')).kind).toBe('unreadable');
  });

  it('accepts an items sum within one unit of the total and warns beyond', () => {
    expect(scan('{"merchant":"Lidl","total":100,"items":[{"name":"A","amount":60},{"name":"B","amount":39.01}]}').warnings).toEqual([]);
    const off = scan('{"merchant":"Lidl","total":100,"items":[{"name":"A","amount":60},{"name":"B","amount":38.99}]}');
    expect(off.warnings).toHaveLength(1);
    expect(off.warnings[0].startsWith(`Součet položek (98,99${NBSP}Kč)`)).toBe(true);
  });

  it('handles the sentinel, an unknown category and a missing currency', () => {
    expect(scan('{"merchant":"Lidl","total":10,"category":"—"}').categoryName).toBeNull();
    expect(scan('{"merchant":"Lidl","total":10,"category":"Elektronika"}').categoryName).toBeNull();
    expect(scan('{"merchant":"Lidl","total":10,"currency":null}', null).currencyCode).toBeNull();
    const invalid = scan('{"merchant":"Lidl","total":10,"currency":"korun"}');
    expect(invalid.currencyCode).toBe('CZK');
    expect(invalid.warnings).toEqual([receiptTexts.warningCurrencyUnreadable()]);
  });

  it('shows the quantity in notes only when it is not one and skips a missing amount', () => {
    expect(receiptNotes([{ name: 'Rohlík', quantity: new Big('3'), amount: new Big('8.70') }, { name: 'Taška', quantity: new Big('1.000'), amount: null }], 'CZK')).toBe(
      `3× Rohlík … 8,70${NBSP}Kč\nTaška`,
    );
  });
});

const model = (id: string, methods: string[] = ['generateContent'], outputTokenLimit: number | null = 8192): GeminiModelDto => ({
  name: `models/${id}`, displayName: id, supportedGenerationMethods: methods, outputTokenLimit,
});

describe('Model catalog', () => {
  it('excludes special-purpose models', () => {
    for (const id of [
      'gemini-embedding-001', 'gemini-embed-text', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image', 'gemini-3-pro-image-preview',
      'gemini-2.0-flash-preview-image-generation', 'gemini-2.0-flash-live-001', 'gemini-2.5-flash-native-audio-preview',
      'gemini-robotics-er-1.5-preview', 'gemini-2.5-computer-use-preview-10-2025', 'gemini-deep-research-pro', 'gemini-learnlm-2.0',
      'gemini-aqa', 'imagen-4.0-generate-001', 'veo-3.0-generate-preview', 'gemma-3-27b-it', 'learnlm-2.0-flash-experimental', 'aqa',
    ]) {
      expect(isReceiptCapable(model(id)), id).toBe(false);
    }
    expect(isReceiptCapable(model('gemini-decision-1', ['generateContent'], 0))).toBe(false);
    expect(isReceiptCapable(model('gemini-3.5-flash-lite', ['embedContent']))).toBe(false);
    expect(isReceiptCapable(model('gemini-x/../y'))).toBe(false);
  });

  it('keeps general models with generateContent, also without outputTokenLimit', () => {
    for (const id of ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-flash-latest', 'gemini-exp-1206']) {
      expect(isReceiptCapable(model(id)), id).toBe(true);
    }
    expect(isReceiptCapable(model('gemini-4-neon', ['generateContent'], null))).toBe(true);
    expect(isReceiptCapable(model('gemini-4-carbon', ['GenerateContent']))).toBe(true);
  });

  it('starts with the newest stable flash-lite without the recommended model', () => {
    const ids = receiptModels(['gemini-4-hydrogen', 'gemini-2.5-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'].map((id) => model(id))).map((m) => m.id);
    expect(ids).toEqual(['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite-preview']);
  });

  it('marks only the recommended model and flags paid-only and preview models', () => {
    const models = receiptModels(['gemini-2.5-flash-lite', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite-preview'].map((id) => model(id)));
    expect(models.some((m) => m.recommended)).toBe(false);
    expect(new Set(models.filter((m) => m.paidTierOnly).map((m) => m.id))).toEqual(new Set(['gemini-4-neon', 'gemini-4-carbon']));
    expect(models.filter((m) => m.preview).map((m) => m.id)).toEqual(['gemini-3.1-flash-lite-preview']);
    expect(receiptModels([model('gemini-3.5-flash-lite'), model('gemini-4-hydrogen')]).map((m) => m.recommended)).toEqual([true, false]);
    expect(FALLBACK_MODELS[0].recommended).toBe(true);
  });

  it('falls back to the documented default models when nothing is usable', () => {
    expect(receiptModels([])).toEqual(FALLBACK_MODELS);
    expect(receiptModels([model('gemma-3-27b-it')])).toEqual(FALLBACK_MODELS);
    expect(FALLBACK_MODELS[0].id).toBe(RECOMMENDED_MODEL_ID);
  });
});

describe('HTTP errors', () => {
  it('maps statuses and the ErrorInfo reason like GeminiErrors.kt', () => {
    expect(fromHttp(400, '{"error":{"code":400,"details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID"}]}}', null).kind).toBe('invalidKey');
    expect(fromHttp(401, '', null).kind).toBe('invalidKey');
    expect(fromHttp(403, '{"error":{"message":"  leaked  "}}', null)).toMatchObject({ kind: 'permissionDenied', detail: 'leaked' });
    expect(fromHttp(404, '', 'gemini-x')).toMatchObject({ kind: 'modelNotFound', detail: 'gemini-x' });
    expect(fromHttp(404, '', null)).toMatchObject({ kind: 'server', code: 404 });
    expect(fromHttp(302, '', null)).toMatchObject({ kind: 'server', code: 302 });
    expect(fromHttp(500, `{"error":{"message":"${'x'.repeat(400)}"}}`, null).detail).toHaveLength(300);
  });
});
