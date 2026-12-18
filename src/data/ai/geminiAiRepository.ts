/*
 * AiRepository over the Google Gemini Developer API (REST v1beta, generateContent) with the user's own Google AI Studio
 * key (Android: GeminiAiRepository.kt; spec docs/AI_ATTACHMENTS_NOTES.md, the reviewer corrections override it).
 *
 * Security:
 * - The browser calls https://generativelanguage.googleapis.com directly with fetch; the key never passes through the
 *   Lampyris web server. It travels only in the x-goog-api-key header, never in a URL; redirects are refused, cookies
 *   and the referrer are not sent.
 * - The key is stored encrypted (aiKeyStorage.ts) and only after a successful smoke test; getSettings() never exposes
 *   it.
 *
 * On the web there is no Google Play purchase: the features work as soon as a key and a model are saved. Every
 * function throws AiError only (plus an AbortError DOMException when the caller's signal aborts a chat).
 */
import {
  AiError, type AiModel, type AiRepository, type AiSettings, type ChatAnswer, type ChatContext, type ChatHistory, type ChatToolbox, type CategorySuggestion, type MailPayment,
  type JsonObject, type ParsedTransaction, RECEIPT_JPEG, RECEIPT_PDF, type ReceiptScan, type RuleCandidate, type RuleSuggestion,
  type TransactionParseContext,
} from '@/domain/ai';
import { type LocalDate, today as browserToday } from '@/lib/dates';
import type { AiKeyCipher, AiSettingsStore, StoredAiSettings } from './aiKeyStorage';
import { EMPTY_STORED_AI_SETTINGS } from './aiKeyStorage';
import * as chat from './chatRequests';
import { aiErrors, fromHttp } from './geminiErrors';
import { receiptRequest, receiptThinkingLevel, smokeTestRequest } from './geminiRequests';
import { isJsonObject } from './json';
import { categoryRequest, toCategorySuggestions } from './categorySuggestions';
import { mailPaymentsRequest, maskedMail, toMailPayments } from './mailPayments';
import { type GeminiModelDto, MODEL_ID, receiptModels } from './modelCatalog';
import { NameChoices, ReceiptCategories } from './nameChoices';
import { answerJson, decodeResponse, normalizeCurrency, parseReceipt } from './receiptParser';
import { RuleBatch, parseRuleSuggestions, ruleActionTypes, ruleSuggestionRequest } from './ruleSuggestions';
import {
  MAX_TEXT_LENGTH, TextEntryLists, normalizeSentence, sentenceTexts, toParsedTransaction, transactionTextRequest,
} from './transactionText';
import { t } from '@/i18n/i18n';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/';
export const API_KEY_HEADER = 'x-goog-api-key';
const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const RETRY_DELAY_MS = 1000;
/** Thinking models can take tens of seconds. */
const TIMEOUT_MS = 90_000;
/** Inline request limit is 20 MB including Base64 (+33 %) and prompts; receipts are ~0.3–1.5 MB. */
const MAX_DOCUMENT_BYTES = 12 * 1024 * 1024;
/** Longest key accepted at all (Android: MAX_AI_KEY_LENGTH of the settings field). */
const MAX_KEY_LENGTH = 512;

export interface GeminiAiRepositoryOptions {
  store: AiSettingsStore;
  cipher: AiKeyCipher;
  fetch?: typeof fetch;
  /** Ends with "/". */
  baseUrl?: string;
  today?: () => LocalDate;
  retryDelayMs?: number;
  timeoutMs?: number;
}

interface SavedConfig {
  key: string;
  encryptedKey: string;
  modelId: string | null;
}

const settingsOf = (stored: StoredAiSettings): AiSettings => ({
  hasKey: stored.encryptedKey !== null,
  modelId: stored.modelId,
  modelDisplayName: stored.modelDisplayName,
  consentGiven: stored.consentGiven,
  textEntryConsentGiven: stored.textEntryConsentGiven,
  chatConsentGiven: stored.chatConsentGiven,
  mailConsentGiven: stored.mailConsentGiven,
  importConsentGiven: stored.importConsentGiven,
});

const sameSettings = (a: AiSettings, b: AiSettings) =>
  a.hasKey === b.hasKey &&
  a.modelId === b.modelId &&
  a.modelDisplayName === b.modelDisplayName &&
  a.consentGiven === b.consentGiven &&
  a.textEntryConsentGiven === b.textEntryConsentGiven &&
  a.chatConsentGiven === b.chatConsentGiven &&
  a.mailConsentGiven === b.mailConsentGiven &&
  a.importConsentGiven === b.importConsentGiven;

const label = (model: AiModel) => model.displayName.trim() || model.id;

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

/** A 400 that names the thinking level: retried once without thinkingConfig. */
const rejectsThinking = (e: unknown) => e instanceof AiError && e.kind === 'server' && e.code === 400 && /thinking/i.test(e.message);

export class GeminiAiRepository implements AiRepository {
  private readonly store: AiSettingsStore;
  private readonly cipher: AiKeyCipher;
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly todayFn: () => LocalDate;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly listeners = new Set<() => void>();
  private snapshot: AiSettings;

  constructor(options: GeminiAiRepositoryOptions) {
    this.store = options.store;
    this.cipher = options.cipher;
    this.fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.baseUrl = options.baseUrl ?? GEMINI_BASE_URL;
    this.todayFn = options.today ?? browserToday;
    this.retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.snapshot = settingsOf(this.readStore());
    this.store.subscribe(() => this.refresh());
  }

  // ---- Settings ----

  getSettings(): AiSettings {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readStore(): StoredAiSettings {
    try {
      return this.store.read();
    } catch {
      return EMPTY_STORED_AI_SETTINGS;
    }
  }

  private refresh(): void {
    const next = settingsOf(this.readStore());
    if (sameSettings(next, this.snapshot)) return;
    this.snapshot = next;
    for (const l of [...this.listeners]) l();
  }

  /** Runs a local storage operation; its failures become AiError 'storage'. */
  private updateStore(transform: (current: StoredAiSettings) => StoredAiSettings): void {
    try {
      this.store.update(transform);
    } catch (e) {
      throw aiErrors.storage(e);
    } finally {
      this.refresh();
    }
  }

  async listModels(apiKey: string): Promise<AiModel[]> {
    return this.fetchModels(validKey(apiKey));
  }

  async listModelsWithSavedKey(): Promise<AiModel[]> {
    return this.fetchModels((await this.savedConfig()).key);
  }

  async saveKey(apiKey: string, model: AiModel): Promise<void> {
    const key = validKey(apiKey);
    await this.smokeTest(key, model.id);
    let encrypted: string;
    try {
      encrypted = await this.cipher.encrypt(key);
    } catch (e) {
      throw aiErrors.storage(e);
    }
    this.updateStore((s) => ({ ...s, encryptedKey: encrypted, modelId: model.id, modelDisplayName: label(model) }));
  }

  async setModel(model: AiModel): Promise<void> {
    const saved = await this.savedConfig();
    await this.smokeTest(saved.key, model.id);
    // Only when the key was not replaced or removed meanwhile.
    this.updateStore((s) => (s.encryptedKey === saved.encryptedKey ? { ...s, modelId: model.id, modelDisplayName: label(model) } : s));
  }

  async removeKey(): Promise<void> {
    this.updateStore(() => EMPTY_STORED_AI_SETTINGS);
    try {
      await this.cipher.deleteKey();
    } catch (e) {
      throw aiErrors.storage(e);
    }
  }

  async setConsent(given: boolean): Promise<void> {
    this.updateStore((s) => ({ ...s, consentGiven: given }));
  }

  async setTextEntryConsent(given: boolean): Promise<void> {
    this.updateStore((s) => ({ ...s, textEntryConsentGiven: given }));
  }

  async setChatConsent(given: boolean): Promise<void> {
    this.updateStore((s) => ({ ...s, chatConsentGiven: given }));
  }

  async setMailConsent(given: boolean): Promise<void> {
    this.updateStore((s) => ({ ...s, mailConsentGiven: given }));
  }

  async setImportConsent(given: boolean): Promise<void> {
    this.updateStore((s) => ({ ...s, importConsentGiven: given }));
  }

  // ---- Features ----

  async scanReceipt(document: Blob, categories: string[], preferredCurrency: string | null, mimeType?: string): Promise<ReceiptScan> {
    const type = mimeType ?? (document.type === RECEIPT_PDF ? RECEIPT_PDF : RECEIPT_JPEG);
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const pdf = type === RECEIPT_PDF;
    if (document.size === 0) throw aiErrors.unreadable(t(pdf ? 'aimsg_receipt_file_empty' : 'aimsg_receipt_photo_empty'));
    if (document.size > MAX_DOCUMENT_BYTES) throw aiErrors.unreadable(t(pdf ? 'aimsg_receipt_file_too_large' : 'aimsg_receipt_photo_too_large'));
    let base64: string;
    try {
      base64 = await blobToBase64(document);
    } catch (e) {
      throw aiErrors.unreadable(e instanceof Error ? e.message : 'unreadable file');
    }
    const today = this.todayFn();
    const currency = normalizeCurrency(preferredCurrency);
    const options = new ReceiptCategories(categories);
    const thinking = receiptThinkingLevel(modelId);
    let body: string;
    try {
      body = await this.generateContent(saved.key, modelId, receiptRequest(base64, options, currency, today, thinking, type));
    } catch (e) {
      // A model that rejects the thinking level (400 naming "thinking") gets one retry with its default (§4.1).
      if (thinking === null || !rejectsThinking(e)) throw e;
      body = await this.generateContent(saved.key, modelId, receiptRequest(base64, options, currency, today, null, type));
    }
    return parseReceipt(body, options, currency, today);
  }

  /**
   * Sends the sentence (whitespace collapsed, at most MAX_TEXT_LENGTH characters), today's date with the weekday and
   * the calendar of relative date words, the primary currency code and the account/category/budget names.
   */
  async parseTransaction(text: string, context: TransactionParseContext): Promise<ParsedTransaction> {
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const sentence = normalizeSentence(text);
    if (!sentence) throw aiErrors.unreadable(sentenceTexts.unreadableEmptyText());
    if (sentence.length > MAX_TEXT_LENGTH) throw aiErrors.unreadable(sentenceTexts.unreadableTooLong(MAX_TEXT_LENGTH));
    const lists = TextEntryLists.of(context);
    const currency = normalizeCurrency(context.currencyCode ?? null);
    const body = await this.generateStructured(saved.key, modelId, lists.hasEnum, (thinking, inPrompt) =>
      transactionTextRequest(sentence, inPrompt ? lists.listedInPrompt() : lists, context.today, currency, thinking),
    );
    return toParsedTransaction(answerJson(body), sentence, lists, context);
  }

  /**
   * Sends at most 100 candidates (local ids, masked descriptions and counterparties, amounts, types; no Firefly ids,
   * account numbers or notes) and the category/budget names. Returns [] without a request when there is nothing to
   * send or no category and no budget to set.
   */
  async suggestRules(transactions: RuleCandidate[], categories: string[], budgets: string[]): Promise<RuleSuggestion[]> {
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const batch = new RuleBatch(transactions);
    const categoryChoices = new NameChoices(categories);
    const budgetChoices = new NameChoices(budgets);
    if (batch.rows.length === 0 || ruleActionTypes(categoryChoices, budgetChoices).length === 0) return [];
    const body = await this.generateStructured(saved.key, modelId, false, (thinking) =>
      ruleSuggestionRequest(batch, categoryChoices, budgetChoices, thinking),
    );
    return parseRuleSuggestions(answerJson(body), batch, categoryChoices, budgetChoices);
  }

  async suggestCategories(transactions: RuleCandidate[], categories: string[], budgets: string[]): Promise<CategorySuggestion[]> {
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const batch = new RuleBatch(transactions);
    const categoryChoices = new NameChoices(categories);
    const budgetChoices = new NameChoices(budgets);
    if (batch.rows.length === 0 || (categoryChoices.isEmpty && budgetChoices.isEmpty)) return [];
    const body = await this.generateStructured(saved.key, modelId, true, (thinking, inPrompt) =>
      categoryRequest(batch, inPrompt ? categoryChoices.listedInPrompt() : categoryChoices, inPrompt ? budgetChoices.listedInPrompt() : budgetChoices, thinking),
    );
    return toCategorySuggestions(answerJson(body), batch, categoryChoices, budgetChoices);
  }

  async readMailPayments(text: string): Promise<MailPayment[]> {
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const sent = maskedMail(text);
    const body = await this.generateStructured(saved.key, modelId, false, (thinking) => mailPaymentsRequest(sent, thinking));
    return toMailPayments(answerJson(body), sent);
  }

  /**
   * Function-calling loop: sends the trimmed history plus the new message; while the model asks for tools, runs them
   * and sends their results back, at most MAX_TOOL_ROUNDS rounds, then once more with calls forbidden. The model's
   * turns are kept verbatim; calls in a final answer are dropped from it. An invalid call is repeated
   * MAX_BAD_CALL_RETRIES times, then the model must answer from what it has read. A 400 naming "thinking" is retried
   * once without it.
   */
  async chat(
    history: ChatHistory,
    message: string,
    context: ChatContext,
    toolbox: ChatToolbox,
    onToolCall?: (name: string) => void,
    signal?: AbortSignal,
  ): Promise<ChatAnswer> {
    if (signal?.aborted) throw abortError();
    const saved = await this.savedConfig();
    const modelId = saved.modelId;
    if (modelId === null) throw aiErrors.notConfigured();
    const text = chat.normalizeMessage(message);
    if (!text) throw aiErrors.unreadable('empty message');
    if (text.length > chat.MAX_MESSAGE_LENGTH) throw aiErrors.unreadable('message too long');

    const contents: JsonObject[] = chat.historyForNextMessage(history.contents);
    contents.push(chat.userText(text, context.screen));
    const used: string[] = [];
    let thinking = receiptThinkingLevel(modelId);
    let round = 0;
    let badCalls = 0;
    for (;;) {
      if (signal?.aborted) throw abortError();
      const allowCalls = round < chat.MAX_TOOL_ROUNDS;
      let turn: chat.ChatModelTurn;
      try {
        const request = chat.chatRequest(contents, context, toolbox.tools, allowCalls, thinking);
        turn = chat.parseTurn(await this.generateContent(saved.key, modelId, request, signal));
      } catch (e) {
        if (thinking !== null && rejectsThinking(e)) {
          thinking = null;
          continue;
        }
        throw e;
      }
      if (turn.badCall) {
        badCalls++;
        if (badCalls <= chat.MAX_BAD_CALL_RETRIES) continue; // the same request again
        if (allowCalls) {
          round = chat.MAX_TOOL_ROUNDS; // answer from what was read so far
          continue;
        }
        throw aiErrors.unreadable(`finishReason ${turn.finishReason}`);
      }
      if (turn.calls.length === 0 || !allowCalls) {
        if (!turn.text) throw aiErrors.unreadable('no text after the tool calls');
        contents.push(chat.withoutFunctionCalls(turn.content));
        return { text: turn.text, history: { contents: [...contents] }, toolsUsed: used };
      }
      contents.push(turn.content);
      const results: JsonObject[] = [];
      for (const call of turn.calls) {
        if (signal?.aborted) throw abortError();
        if (!used.includes(call.name)) used.push(call.name);
        onToolCall?.(call.name);
        results.push(await toolbox.call(call.name, call.args));
      }
      contents.push(chat.functionResponses(turn.calls, results));
      round++;
    }
  }

  /**
   * generateContent for the text features with the receipt's thinking handling. A 400 naming "thinking" is retried
   * once without thinkingConfig; another 400 is retried once with every name list in the prompt when
   * [canListInPrompt] (schema too complex, docs/PHASE4_NOTES.md F0). Everything else is reported as it is.
   */
  private async generateStructured(
    key: string,
    modelId: string,
    canListInPrompt: boolean,
    build: (thinkingLevel: string | null, listsInPrompt: boolean) => JsonObject,
  ): Promise<string> {
    let thinking = receiptThinkingLevel(modelId);
    let listsInPrompt = false;
    for (;;) {
      try {
        return await this.generateContent(key, modelId, build(thinking, listsInPrompt));
      } catch (e) {
        if (!(e instanceof AiError) || e.kind !== 'server' || e.code !== 400) throw e;
        if (thinking !== null && /thinking/i.test(e.message)) thinking = null;
        else if (canListInPrompt && !listsInPrompt) listsInPrompt = true;
        else throw e;
      }
    }
  }

  // ---- Key and settings ----

  /**
   * The saved key (decrypted) and model; notConfigured when there is no usable key. Every call that sends anything
   * with the saved key starts here.
   */
  private async savedConfig(): Promise<SavedConfig> {
    const stored = this.readStore();
    const encrypted = stored.encryptedKey;
    if (encrypted === null) throw aiErrors.notConfigured();
    let key: string | null;
    try {
      key = await this.cipher.decrypt(encrypted);
    } catch {
      key = null;
    }
    if (!key || !key.trim()) {
      // The browser lost the AES key (site data cleared): forget the unusable ciphertext, so the UI asks again.
      try {
        this.store.update((s) => (s.encryptedKey === encrypted ? { ...s, encryptedKey: null } : s));
      } catch {
        // Best effort; notConfigured below is what matters.
      }
      this.refresh();
      throw aiErrors.notConfigured();
    }
    return { key, encryptedKey: encrypted, modelId: stored.modelId };
  }

  // ---- Gemini API ----

  private async fetchModels(key: string): Promise<AiModel[]> {
    const models: GeminiModelDto[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | null = null;
    let pages = 0;
    do {
      const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
      if (pageToken !== null) params.set('pageToken', pageToken);
      const body = await this.send(key, `${this.baseUrl}models?${params}`, { method: 'GET' }, null);
      const page = decodeModelList(body);
      models.push(...page.models);
      const next = page.nextPageToken?.trim() ? page.nextPageToken : null;
      pageToken = next !== null && !seenTokens.has(next) ? next : null;
      if (pageToken !== null) seenTokens.add(pageToken);
      pages++;
    } while (pageToken !== null && pages < MAX_PAGES);
    return receiptModels(models);
  }

  /** Any 2xx Gemini answer proves the key may run inference on [modelId]; its text does not matter. */
  private async smokeTest(key: string, modelId: string): Promise<void> {
    decodeResponse(await this.generateContent(key, modelId, smokeTestRequest()));
  }

  /** POST models/{id}:generateContent; returns the raw 2xx body. */
  private async generateContent(key: string, modelId: string, body: JsonObject, signal?: AbortSignal): Promise<string> {
    if (!MODEL_ID.test(modelId)) throw aiErrors.modelNotFound(modelId);
    return this.send(
      key,
      `${this.baseUrl}models/${modelId}:generateContent`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      modelId,
      signal,
    );
  }

  /** Sends with the key header; retries once after a short pause on 503 (model overloaded), maps other errors. */
  private async send(key: string, url: string, init: RequestInit, modelId: string | null, signal?: AbortSignal): Promise<string> {
    let retried = false;
    for (;;) {
      const [code, body] = await this.execute(key, url, init, signal);
      if (code >= 200 && code <= 299) return body;
      if (code === 503 && !retried) {
        retried = true;
        await delay(this.retryDelayMs, signal);
        continue;
      }
      throw fromHttp(code, body, modelId);
    }
  }

  private async execute(key: string, url: string, init: RequestInit, signal?: AbortSignal): Promise<[number, string]> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await this.fetchFn(url, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), [API_KEY_HEADER]: key },
        // A redirect would carry the key header elsewhere: never follow one.
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: combined,
      });
      return [response.status, await response.text()];
    } catch (e) {
      if (signal?.aborted) throw abortError();
      if (timeout.aborted) throw aiErrors.network('timeout', true);
      // Never the error's own text: it could contain the URL. Browsers say only "Failed to fetch" anyway.
      throw aiErrors.network(e instanceof Error ? e.name : 'network');
    }
  }
}

/** Trimmed key. Its format is not documented, so only emptiness, length and header-safe characters are checked. */
function validKey(apiKey: string): string {
  const key = apiKey.trim();
  if (!key || key.length > MAX_KEY_LENGTH || /[^!-~]/.test(key)) throw aiErrors.invalidKey();
  return key;
}

function decodeModelList(body: string): { models: GeminiModelDto[]; nextPageToken: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw aiErrors.server(0, 'Unexpected response from the Gemini API');
  }
  if (!isJsonObject(parsed)) throw aiErrors.server(0, 'Unexpected response from the Gemini API');
  const models = Array.isArray(parsed.models)
    ? parsed.models.filter(isJsonObject).map((m) => ({
        name: typeof m.name === 'string' ? m.name : '',
        displayName: typeof m.displayName === 'string' ? m.displayName : null,
        description: typeof m.description === 'string' ? m.description : null,
        outputTokenLimit: typeof m.outputTokenLimit === 'number' ? m.outputTokenLimit : null,
        supportedGenerationMethods: Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods.filter((x): x is string => typeof x === 'string') : [],
        thinking: typeof m.thinking === 'boolean' ? m.thinking : null,
      }))
    : [];
  return { models, nextPageToken: typeof parsed.nextPageToken === 'string' ? parsed.nextPageToken : null };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
