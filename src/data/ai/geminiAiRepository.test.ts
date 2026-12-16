/*
 * Port of the Android GeminiAiRepositoryTest: the repository against a fake fetch with the SYNTHETIC Gemini fixtures.
 * The browser storage is replaced by an in-memory store and a reversible fake cipher.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AiError, type AiErrorKind, type AiModel, RECEIPT_PDF, isAiReady } from '@/domain/ai';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import { EMPTY_STORED_AI_SETTINGS } from './aiKeyStorage';
import { GeminiAiRepository } from './geminiAiRepository';
import { smokeTestPrompt, receiptThinkingLevel } from './geminiRequests';
import { RECOMMENDED_MODEL_ID } from './modelCatalog';
import { receiptTexts } from './receiptParser';
import {
  FakeCipher, FakeGemini, KEY, MemoryStore, NBSP, configured, jsonOf, keyOnlyInHeader, rejection, testRepository,
} from './__fixtures__/support';

const FLASH_LITE: AiModel = { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportsThinking: true };
/** Bytes whose Base64 contains '+' and '/'. */
const JPEG = new Blob([Uint8Array.from({ length: 200 }, (_, i) => (i * 37 + 251) & 0xff)], { type: 'image/jpeg' });
const PDF = new Blob([new TextEncoder().encode('%PDF-1.4 sample')], { type: RECEIPT_PDF });
const base64Of = async (blob: Blob) => Buffer.from(await blob.arrayBuffer()).toString('base64');

async function expectKind(promise: Promise<unknown>, kind: AiErrorKind): Promise<AiError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(AiError);
  expect((error as AiError).kind).toBe(kind);
  return error as AiError;
}

let gemini: FakeGemini;
let store: MemoryStore;
let cipher: FakeCipher;
const repository = () => testRepository(gemini, store, cipher);

beforeEach(() => {
  setLanguageForTests('cs');
  gemini = new FakeGemini();
  store = new MemoryStore();
  cipher = new FakeCipher();
});

describe('models.list', () => {
  it('pages through the list, keeps general generateContent models and puts the recommended first', async () => {
    gemini.enqueueFixture('gemini_models_page1.json').enqueueFixture('gemini_models_page2.json');

    const models = await repository().listModels(`  ${KEY}\n`);

    expect(models.map((m) => m.id)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-flash-latest',
      'gemini-4-hydrogen',
      'gemini-3.9-flash-preview', 'gemini-exp-1206',
    ]);
    expect(models[0].id).toBe(RECOMMENDED_MODEL_ID);
    expect(models[0].displayName).toBe('Gemini 3.5 Flash-Lite');
    expect(models[0].supportsThinking).toBe(true);
    expect(models.find((m) => m.id === 'gemini-exp-1206')?.supportsThinking).toBe(false);

    const first = gemini.take();
    expect(first.method).toBe('GET');
    expect(first.url.pathname).toBe('/v1beta/models');
    expect(first.url.searchParams.get('pageSize')).toBe('1000');
    expect(first.url.searchParams.get('pageToken')).toBeNull();
    expect(keyOnlyInHeader(first)).toBe(true);
    const second = gemini.take();
    expect(second.url.searchParams.get('pageToken')).toBe('page-2-token');
    expect(keyOnlyInHeader(second)).toBe(true);
    expect(gemini.count).toBe(2);
    expect(store.state).toEqual(EMPTY_STORED_AI_SETTINGS);
  });

  it('maps an invalid key to invalidKey and rejects malformed keys without a request', async () => {
    gemini.enqueueFixture('gemini_error_api_key_invalid.json', 400);
    await expectKind(repository().listModels(KEY), 'invalidKey');
    expect(keyOnlyInHeader(gemini.take())).toBe(true);

    await expectKind(repository().listModels('   '), 'invalidKey');
    await expectKind(repository().listModels('abc\ndef'), 'invalidKey');
    await expectKind(repository().listModels('klíč-s-diakritikou'), 'invalidKey');
    expect(gemini.count).toBe(1);
  });

  it('maps 403 to permissionDenied and 429 or 402 to quotaExceeded, with the server message', async () => {
    gemini.enqueueFixture('gemini_error_permission_denied.json', 403);
    expect((await expectKind(repository().listModels(KEY), 'permissionDenied')).detail).toBe(
      'Your API key was reported as leaked. Please use another API key.',
    );
    gemini.enqueueFixture('gemini_error_quota.json', 429);
    expect((await expectKind(repository().listModels(KEY), 'quotaExceeded')).detail).toBe(
      'You exceeded your current quota, please check your plan and billing details.',
    );
    gemini.enqueue('{"error":{"code":402,"status":"RESOURCE_EXHAUSTED"}}', 402);
    expect((await expectKind(repository().listModels(KEY), 'quotaExceeded')).detail).toBeNull();
    gemini.enqueueFixture('gemini_error_invalid_argument.json', 400);
    expect((await expectKind(repository().listModels(KEY), 'server')).code).toBe(400);
    gemini.enqueue('<html>oops</html>', 500, 'text/html');
    expect((await expectKind(repository().listModels(KEY), 'server')).code).toBe(500);
  });

  it('maps a network failure to network, a timeout to network with detail "timeout"', async () => {
    gemini.enqueueError(new TypeError('Failed to fetch'));
    expect((await expectKind(repository().listModels(KEY), 'network')).detail).toBeNull();
    const slow = new GeminiAiRepository({
      store,
      cipher,
      baseUrl: 'https://gemini.test/v1beta/',
      timeoutMs: 5,
      fetch: (_input, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'TimeoutError')))),
    });
    expect((await expectKind(slow.listModels(KEY), 'network')).detail).toBe('timeout');
  });
});

describe('saveKey / setModel / removeKey', () => {
  it('stores nothing when the smoke test fails', async () => {
    gemini.enqueueFixture('gemini_error_permission_denied.json', 403);
    await expectKind(repository().saveKey(KEY, FLASH_LITE), 'permissionDenied');
    gemini.enqueueFixture('gemini_error_not_found.json', 404);
    expect((await expectKind(repository().saveKey(KEY, { id: 'gemini-9-ultra', displayName: 'Gemini 9' }), 'modelNotFound')).detail).toBe('gemini-9-ultra');
    gemini.enqueueFixture('gemini_error_api_key_invalid.json', 400);
    await expectKind(repository().saveKey(KEY, FLASH_LITE), 'invalidKey');
    // A 200 that is not a Gemini answer (e.g. a captive portal page) does not count as a passed smoke test.
    gemini.enqueue('<html>Wi-Fi login</html>', 200, 'text/html');
    expect((await expectKind(repository().saveKey(KEY, FLASH_LITE), 'server')).code).toBe(0);

    expect(store.state).toEqual(EMPTY_STORED_AI_SETTINGS);
    expect(cipher.encryptCalls).toBe(0);
    expect(repository().getSettings().hasKey).toBe(false);
  });

  it('runs a tiny smoke test and then stores the encrypted key and the model', async () => {
    gemini.enqueueFixture('gemini_smoke_ok.json');
    const repo = repository();
    let notified = 0;
    repo.subscribe(() => notified++);

    await repo.saveKey(` ${KEY} \n`, FLASH_LITE);

    const request = gemini.take();
    expect(request.method).toBe('POST');
    expect(request.url.pathname).toBe('/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(request.headers.get('content-type')).toMatch(/^application\/json/);
    expect(keyOnlyInHeader(request)).toBe(true);
    const body = jsonOf(request);
    expect(Object.keys(body).sort()).toEqual(['contents', 'store']);
    expect(body.store).toBe(false);
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: smokeTestPrompt() }] }]);

    expect(store.state.encryptedKey).toBe(FakeCipher.encode(KEY));
    expect(store.state.encryptedKey).not.toContain(KEY);
    expect(store.state.modelId).toBe('gemini-3.5-flash-lite');
    expect(store.state.modelDisplayName).toBe('Gemini 3.5 Flash-Lite');
    expect(repo.getSettings()).toEqual({
      hasKey: true, modelId: 'gemini-3.5-flash-lite', modelDisplayName: 'Gemini 3.5 Flash-Lite',
      consentGiven: false, textEntryConsentGiven: false, chatConsentGiven: false, mailConsentGiven: false, importConsentGiven: false,
    });
    expect(isAiReady(repo.getSettings())).toBe(true);
    expect(notified).toBe(1);
    // A stable snapshot for useSyncExternalStore.
    expect(repo.getSettings()).toBe(repo.getSettings());
  });

  it('setModel smoke-tests the new model with the saved key and keeps the key', async () => {
    configured(store);
    const encrypted = store.state.encryptedKey;
    gemini.enqueueFixture('gemini_smoke_ok.json');

    await repository().setModel({ id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' });

    const request = gemini.take();
    expect(request.url.pathname).toBe('/v1beta/models/gemini-4-hydrogen:generateContent');
    expect(keyOnlyInHeader(request)).toBe(true);
    expect(store.state.modelId).toBe('gemini-4-hydrogen');
    expect(store.state.modelDisplayName).toBe('Gemini 4 Hydrogen');
    expect(store.state.encryptedKey).toBe(encrypted);
    expect(store.state.consentGiven).toBe(true);

    gemini.enqueueFixture('gemini_error_not_found.json', 404);
    await expectKind(repository().setModel({ id: 'gemini-9-ultra', displayName: 'Gemini 9' }), 'modelNotFound');
    expect(store.state.modelId).toBe('gemini-4-hydrogen');
  });

  it('listModelsWithSavedKey uses the saved key', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_models_page2.json');
    expect((await repository().listModelsWithSavedKey())[0].id).toBe('gemini-3.5-flash-lite');
    expect(keyOnlyInHeader(gemini.take())).toBe(true);
  });

  it('removeKey forgets the key, the model and the consents', async () => {
    configured(store, 'gemini-3.5-flash-lite', { chatConsentGiven: true });
    const repo = repository();
    await repo.removeKey();
    expect(store.state).toEqual(EMPTY_STORED_AI_SETTINGS);
    expect(cipher.deleted).toBe(true);
    expect(repo.getSettings().hasKey).toBe(false);
    expect(repo.getSettings().chatConsentGiven).toBe(false);
  });

  it('maps a failing local store to storage, not to a Google error', async () => {
    store.fail = true;
    await expectKind(repository().setConsent(true), 'storage');
    expect(gemini.count).toBe(0);
  });

  it('keeps the three consents separate', async () => {
    const repo = repository();
    await repo.setConsent(true);
    expect(repo.getSettings().consentGiven).toBe(true);
    expect(repo.getSettings().textEntryConsentGiven).toBe(false);
    await repo.setTextEntryConsent(true);
    await repo.setConsent(false);
    expect(repo.getSettings()).toMatchObject({ consentGiven: false, textEntryConsentGiven: true, chatConsentGiven: false });
    await repo.setChatConsent(true);
    await repo.setTextEntryConsent(false);
    expect(repo.getSettings()).toMatchObject({ consentGiven: false, textEntryConsentGiven: false, chatConsentGiven: true });
  });

  it('is notConfigured without a key, without a model or with an undecryptable key', async () => {
    await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'notConfigured');
    await expectKind(repository().listModelsWithSavedKey(), 'notConfigured');
    await expectKind(repository().setModel(FLASH_LITE), 'notConfigured');

    configured(store, null);
    await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'notConfigured');

    configured(store);
    store.state = { ...store.state, encryptedKey: 'garbage' };
    const repo = repository();
    await expectKind(repo.scanReceipt(JPEG, [], 'CZK'), 'notConfigured');
    expect(store.state.encryptedKey).toBeNull();
    expect(repo.getSettings().hasKey).toBe(false);
    expect(gemini.count).toBe(0);
  });
});

describe('scanReceipt', () => {
  it('sends a PDF as it is with the invoice rule', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_ok.json');

    await repository().scanReceipt(PDF, [], 'CZK', RECEIPT_PDF);

    const body = jsonOf(gemini.take());
    expect(body.systemInstruction.parts[0].text).toContain('U faktury je total částka k úhradě');
    const inline = body.contents[0].parts[0].inlineData;
    expect(inline.mimeType).toBe('application/pdf');
    expect(inline.data).toBe(await base64Of(PDF));
  });

  it('refuses an empty PDF with a file message, a photo keeps its own', async () => {
    configured(store);
    expect((await expectKind(repository().scanReceipt(new Blob([]), [], 'CZK', RECEIPT_PDF), 'unreadable')).message).toBe('Soubor je prázdný.');
    expect((await expectKind(repository().scanReceipt(new Blob([]), [], 'CZK'), 'unreadable')).message).toBe('Fotografie je prázdná.');
  });

  it('sends image, prompt and schema and parses amounts as Big with Czech notes', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_ok.json');

    const scan = await repository().scanReceipt(JPEG, ['Potraviny', ' Restaurace ', 'Potraviny', ''], 'czk');

    const request = gemini.take();
    expect(request.url.pathname).toBe('/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(keyOnlyInHeader(request)).toBe(true);
    for (const forbidden of ['temperature', 'topP', 'topK', 'candidateCount', 'maxOutputTokens', 'thinking', 'responseSchema"']) {
      expect(request.bodyText).not.toContain(forbidden);
    }
    const body = jsonOf(request);
    expect(Object.keys(body).sort()).toEqual(['contents', 'generationConfig', 'store', 'systemInstruction']);
    expect(body.store).toBe(false);
    const system: string = body.systemInstruction.parts[0].text;
    expect(system).toContain('Zaokrouhlení');
    expect(system).toContain('Neopisuj čísla platebních karet');
    expect(system).toContain('Nákup potravin – Albert');
    const content = body.contents[0];
    expect(content.role).toBe('user');
    expect(content.parts).toHaveLength(2);
    expect(content.parts[0].inlineData).toEqual({ mimeType: 'image/jpeg', data: await base64Of(JPEG) });
    expect(content.parts[1].text).toContain('Dnešní datum: 2026-12-10.');
    expect(content.parts[1].text).toContain('Výchozí měna: CZK.');
    expect(Object.keys(body.generationConfig).sort()).toEqual(['responseJsonSchema', 'responseMimeType']);
    const schema = body.generationConfig.responseJsonSchema;
    expect(schema.properties.category.enum).toEqual(['Potraviny', 'Restaurace', '—']);
    expect(schema.required).toContain('category');
    expect(schema.properties.merchant.type).toEqual(['string', 'null']);

    expect(scan.merchant).toBe('Albert');
    expect(scan.date).toBe('2026-12-08');
    expect(scan.total?.eq('1275.50')).toBe(true);
    expect(scan.currencyCode).toBe('CZK');
    expect(scan.description).toBe('Nákup potravin – Albert');
    expect(scan.categoryName).toBe('Potraviny');
    expect(scan.items).toHaveLength(6);
    expect(scan.items[0].name).toBe('Rohlík tukový');
    expect(scan.items[0].quantity?.eq(2)).toBe(true);
    expect(scan.items[0].amount?.eq('7.80')).toBe(true);
    expect(scan.items[2].quantity?.eq('0.456')).toBe(true);
    expect(scan.items[4].quantity).toBeNull();
    expect(scan.items[4].amount?.eq('-5.00')).toBe(true);
    expect(scan.warnings).toEqual([]);
    expect(scan.notes).toBe(
      [
        `2× Rohlík tukový … 7,80${NBSP}Kč`,
        `Mléko polotučné 1,5 % … 24,90${NBSP}Kč`,
        `0,456× Banány … 13,63${NBSP}Kč`,
        `Víno Rulandské šedé … 1${NBSP}234,50${NBSP}Kč`,
        `Sleva Albert karta … -5,00${NBSP}Kč`,
        `Zaokrouhlení … -0,33${NBSP}Kč`,
      ].join('\n'),
    );
  });

  it('has no category in the schema without categories and ignores the answer', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_ok.json');
    const scan = await repository().scanReceipt(JPEG, [], null);
    const body = jsonOf(gemini.take());
    const schema = body.generationConfig.responseJsonSchema;
    expect('category' in schema.properties).toBe(false);
    expect(schema.required).not.toContain('category');
    expect(body.contents[0].parts[1].text).not.toContain('Výchozí měna');
    expect(scan.categoryName).toBeNull();
    expect(scan.currencyCode).toBe('CZK');
  });

  it('caps many categories at 100 and lists them in the prompt instead of an enum', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_ok.json');
    const categories = [...Array.from({ length: 120 }, (_, i) => `Kategorie ${i + 1}`), 'Potraviny'];
    await repository().scanReceipt(JPEG, categories, 'CZK');
    const body = jsonOf(gemini.take());
    const category = body.generationConfig.responseJsonSchema.properties.category;
    expect(category.enum).toBeUndefined();
    expect(category.type).toEqual(['string', 'null']);
    const userText: string = body.contents[0].parts[1].text;
    expect(userText).toContain('\n- Kategorie 100');
    expect(userText).not.toContain('Kategorie 101');
  });

  it('drops dubious values with Czech warnings and ignores an unknown category', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_validation.json');
    const scan = await repository().scanReceipt(JPEG, ['Potraviny', 'Restaurace'], 'CZK');
    expect(scan.merchant).toBe('Datart Praha');
    expect(scan.date).toBeNull();
    expect(scan.total?.eq('999.00')).toBe(true);
    expect(scan.currencyCode).toBe('EUR');
    expect(scan.categoryName).toBeNull();
    expect(scan.warnings).toEqual([
      receiptTexts.warningDateRange(`1.${NBSP}3.${NBSP}2019`),
      receiptTexts.warningCurrencyDiffers('EUR', 'CZK'),
      receiptTexts.warningSum(`798,00${NBSP}EUR`, `999,00${NBSP}EUR`),
      receiptTexts.warningLowConfidence(),
    ]);
    expect(scan.notes).toBe(`USB kabel … 199,00${NBSP}EUR\nSluchátka … 599,00${NBSP}EUR`);
  });

  it('maps a blocked prompt and a blocked answer to blocked', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_prompt_blocked.json');
    expect((await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'blocked')).detail).toBe('PROHIBITED_CONTENT');
    gemini.enqueueFixture('gemini_receipt_spii.json');
    expect((await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'blocked')).detail).toBe('SPII');
  });

  it('maps MAX_TOKENS, invalid JSON and a photo without a receipt to unreadable', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_receipt_max_tokens.json');
    expect((await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'unreadable')).message).toBe(receiptTexts.unreadableTruncated());
    gemini.enqueueFixture('gemini_receipt_invalid_json.json');
    expect((await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'unreadable')).message).toBe(receiptTexts.unreadableFormat());
    gemini.enqueueFixture('gemini_receipt_not_receipt.json');
    expect((await expectKind(repository().scanReceipt(JPEG, ['Potraviny'], 'CZK'), 'unreadable')).message).toBe(receiptTexts.unreadableNotReceipt());
    await expectKind(repository().scanReceipt(new Blob([]), [], 'CZK'), 'unreadable');
    expect(gemini.count).toBe(3);
  });

  it('retries 503 once, then reports it; 429 is not retried', async () => {
    configured(store);
    gemini.enqueueFixture('gemini_error_unavailable.json', 503).enqueueFixture('gemini_receipt_ok.json');
    expect((await repository().scanReceipt(JPEG, [], 'CZK')).total?.eq(new Big('1275.50'))).toBe(true);
    expect(gemini.count).toBe(2);

    gemini.enqueueFixture('gemini_error_unavailable.json', 503).enqueueFixture('gemini_error_unavailable.json', 503);
    const error = await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'server');
    expect(error.code).toBe(503);
    expect(error.message).toBe('The model is overloaded. Please try again later.');
    expect(gemini.count).toBe(4);

    gemini.enqueueFixture('gemini_error_quota.json', 429);
    await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'quotaExceeded');
    expect(gemini.count).toBe(5);
  });

  it('uses LOW thinking for Gemini 4 and non-Lite Gemini 3, none for Flash-Lite, 2.5 and unknown ids', () => {
    expect(receiptThinkingLevel('gemini-4-hydrogen')).toBe('LOW');
    expect(receiptThinkingLevel('gemini-4-neon')).toBe('LOW');
    expect(receiptThinkingLevel('gemini-3.8-flash')).toBe('LOW');
    expect(receiptThinkingLevel('gemini-3.5-flash-lite')).toBeNull();
    expect(receiptThinkingLevel('gemini-3.1-flash-lite')).toBeNull();
    expect(receiptThinkingLevel('gemini-2.5-flash-lite')).toBeNull();
    expect(receiptThinkingLevel('gemini-flash-latest')).toBeNull();
  });

  it('asks Hydrogen with LOW thinking and retries once without it when the level is rejected', async () => {
    configured(store, 'gemini-4-hydrogen');
    gemini.enqueueFixture('gemini_receipt_ok.json');
    await repository().scanReceipt(JPEG, [], 'CZK');
    expect(jsonOf(gemini.take()).generationConfig.thinkingConfig.thinkingLevel).toBe('LOW');

    gemini.enqueue('{"error":{"code":400,"message":"Thinking level LOW is not supported for this model.","status":"INVALID_ARGUMENT"}}', 400);
    gemini.enqueueFixture('gemini_receipt_ok.json');
    expect((await repository().scanReceipt(JPEG, [], 'CZK')).total?.eq('1275.50')).toBe(true);
    expect('thinkingConfig' in jsonOf(gemini.take()).generationConfig).toBe(true);
    expect('thinkingConfig' in jsonOf(gemini.take()).generationConfig).toBe(false);

    // Any other 400 is reported as it is, without a retry.
    gemini.enqueueFixture('gemini_error_invalid_argument.json', 400);
    expect((await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'server')).code).toBe(400);
    expect(gemini.count).toBe(4);
  });

  it('never puts a model id that is not a plain path segment into the URL', async () => {
    configured(store, '../models/x?key=1');
    await expectKind(repository().scanReceipt(JPEG, [], 'CZK'), 'modelNotFound');
    expect(gemini.count).toBe(0);
  });
});
