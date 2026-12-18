/*
 * AI features through the Google Gemini API with the user's own Google AI Studio key, ported from the Android app's
 * domain/ai (AiRepository.kt, AiChat.kt). Independent of the Firefly III connection: works with a server and in demo
 * mode. On the web there is no Google Play purchase, so the features are available as soon as a key and a model are
 * set; every feature still needs its own consent before anything is sent to Google.
 *
 * The browser calls the Gemini API directly (https://generativelanguage.googleapis.com); the key never passes through
 * the Lampyris web server.
 */
import type { Big } from '@/lib/decimal';
import type { LocalDate } from '@/lib/dates';

/** A model the user can pick (generateContent with image input). id is without the "models/" prefix. */
export interface AiModel {
  id: string;
  displayName: string;
  description?: string | null;
  supportsThinking?: boolean;
  recommended?: boolean;
  paidTierOnly?: boolean;
  preview?: boolean;
}

/** What the UI may know about the AI setup. The key itself is never exposed after it was saved. */
export interface AiSettings {
  hasKey: boolean;
  modelId: string | null;
  modelDisplayName: string | null;
  /** Receipt photos and PDFs may be sent to Google. */
  consentGiven: boolean;
  /** A typed or dictated sentence ("Zadat větou") may be sent with the names of accounts, categories and budgets. */
  textEntryConsentGiven: boolean;
  /** Chat questions and the data the AI reads to answer them may be sent. */
  chatConsentGiven: boolean;
  /** Texts of the payment e-mails a rule picks for the AI may be sent (web only). */
  mailConsentGiven: boolean;
  /** Texts and amounts of imported transactions may be sent to suggest categories and budgets (web only). */
  importConsentGiven: boolean;
}

export const isAiReady = (s: AiSettings) => s.hasKey && s.modelId !== null;

export interface ReceiptItem {
  name: string;
  quantity?: Big | null;
  /** Line total in the receipt currency (negative for discounts). */
  amount?: Big | null;
}

/** Result of reading a receipt. Every field may be missing; the user reviews it before saving. */
export interface ReceiptScan {
  merchant: string | null;
  date: LocalDate | null;
  total: Big | null;
  /** ISO 4217 code. */
  currencyCode: string | null;
  items: ReceiptItem[];
  description: string | null;
  /** One of the category names passed to scanReceipt, or null. */
  categoryName: string | null;
  /** Items formatted for the transaction notes. */
  notes: string | null;
  /** Validation warnings for the UI, in the UI language. */
  warnings: string[];
}

export const RECEIPT_JPEG = 'image/jpeg';
export const RECEIPT_PDF = 'application/pdf';

/** What the app knows about the user's data when a sentence is turned into a transaction (names only). */
export interface TransactionParseContext {
  today: LocalDate;
  /** Names of the user's asset and liability accounts. */
  accounts: string[];
  categories: string[];
  budgets: string[];
  defaultAccount?: string | null;
  currencyCode?: string | null;
}

/** A transaction draft read from a sentence; the user reviews it in the editor. */
export interface ParsedTransaction {
  /** "withdrawal", "deposit" or "transfer"; null when unclear. */
  type: string | null;
  amount: Big | null;
  /** ISO code when the sentence names the currency explicitly, else null (= the account's currency). */
  currencyCode: string | null;
  date: LocalDate | null;
  description: string | null;
  /** One of context.accounts or null. */
  sourceAccount: string | null;
  /** One of context.accounts (transfer target) or null. */
  destinationAccount: string | null;
  counterparty: string | null;
  category: string | null;
  budget: string | null;
  tags: string[];
  warnings: string[];
}

/** One uncategorised transaction sent for rule suggestions (no account numbers, no notes). */
export interface RuleCandidate {
  id: string;
  description: string;
  counterparty: string | null;
  amount: Big;
  /** "withdrawal", "deposit" or "transfer". */
  type: string;
}

/** The category and budget the AI chose for one transaction: names from the given lists, or null when none fits. */
export interface CategorySuggestion {
  id: string;
  category: string | null;
  budget: string | null;
}

/** A rule proposed by the AI: one trigger and one action from a safe subset of Firefly III keys. */
export interface RuleSuggestion {
  title: string;
  triggerType: string;
  triggerValue: string;
  /** set_category, set_budget, add_tag or set_description. */
  actionType: string;
  actionValue: string;
  exampleIds: string[];
  /** 0..1. */
  confidence: number;
}

/** A card payment the AI read from a bank's e-mail; amounts are positive and were found in the text. */
export interface MailPayment {
  amount: Big;
  currency: string;
  /** What is taken from the account, when the e-mail gives it in another currency than [amount]. */
  accountAmount: Big | null;
  accountCurrency: string | null;
  date: LocalDate | null;
  /** "HH:MM:SS" */
  time: string | null;
  merchant: string | null;
}

export type AiErrorKind =
  | 'notConfigured'
  | 'invalidKey' // 400 API_KEY_INVALID
  | 'permissionDenied' // 403
  | 'quotaExceeded' // 429 or 402
  | 'modelNotFound' // 404
  | 'blocked' // safety block
  | 'unreadable' // no usable answer
  | 'network'
  | 'server'
  | 'storage'; // the browser could not store the key

export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** HTTP status for server errors (0 = not a Gemini response). */
  readonly code: number;
  /** The server's message, model id or block reason. */
  readonly detail: string | null;

  constructor(kind: AiErrorKind, message: string, options: { code?: number; detail?: string | null } = {}) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.code = options.code ?? 0;
    this.detail = options.detail ?? null;
  }
}

// ---- Chat (Gemini function calling over read-only tools) ----

export type JsonObject = Record<string, unknown>;

/** One function the model may call; parameters is a JSON Schema object. name: a-z, 0-9 and underscores. */
export interface ChatTool {
  name: string;
  description: string;
  parameters: JsonObject;
}

/** The read-only tools of a chat and the code that runs them. */
export interface ChatToolbox {
  tools: ChatTool[];
  /** Runs a tool; failures come back as { error: "..." }, never thrown. */
  call(name: string, args: JsonObject): Promise<JsonObject>;
}

/** The conversation so far, opaque to the UI (raw Gemini contents incl. thought signatures). */
export interface ChatHistory {
  readonly contents: readonly JsonObject[];
}

export const EMPTY_CHAT_HISTORY: ChatHistory = { contents: [] };

export interface ChatContext {
  today: LocalDate;
  currencyCode?: string | null;
  demo?: boolean;
  /**
   * What the user has open in the app (web: the chat side panel), described in the UI language, e.g. "obrazovka
   * „Účty“, vedle ní otevřený detail „Běžný účet“ [/accounts/3]". Names in it come from the user's records, so it goes
   * into the user's turn as a marked note (chatRequests.userText), never into the system instruction.
   */
  screen?: string | null;
}

export interface ChatAnswer {
  /** Light Markdown: **bold**, "- " lists. */
  text: string;
  history: ChatHistory;
  /** Tools the model called for this answer, in order, without duplicates. */
  toolsUsed: string[];
}

export interface AiRepository {
  /** Current settings; subscribe() notifies after every change. */
  getSettings(): AiSettings;
  subscribe(listener: () => void): () => void;

  /** Validates the key (models.list) and returns the usable models, recommended first. */
  listModels(apiKey: string): Promise<AiModel[]>;
  listModelsWithSavedKey(): Promise<AiModel[]>;
  /** Smoke test with the key and model; only when it succeeds stores both (the key encrypted). */
  saveKey(apiKey: string, model: AiModel): Promise<void>;
  setModel(model: AiModel): Promise<void>;
  /** Forgets the key, the model and the consents. */
  removeKey(): Promise<void>;
  setConsent(given: boolean): Promise<void>;
  setTextEntryConsent(given: boolean): Promise<void>;
  setChatConsent(given: boolean): Promise<void>;
  setMailConsent(given: boolean): Promise<void>;
  setImportConsent(given: boolean): Promise<void>;

  /** Reads a receipt or invoice: a JPEG (downscaled to ~1600 px) or a PDF. */
  scanReceipt(document: Blob, categories: string[], preferredCurrency: string | null, mimeType?: string): Promise<ReceiptScan>;
  /** Turns a sentence ("včera benzín 1 250 z karty") into a draft; names come only from the context lists. */
  parseTransaction(text: string, context: TransactionParseContext): Promise<ParsedTransaction>;
  /** Proposes rules for uncategorised transactions; invalid proposals are dropped. */
  suggestRules(transactions: RuleCandidate[], categories: string[], budgets: string[]): Promise<RuleSuggestion[]>;
  /** Chooses a category and (for expenses) a budget for each transaction, at most MAX_CANDIDATES of them per call. */
  suggestCategories(transactions: RuleCandidate[], categories: string[], budgets: string[]): Promise<CategorySuggestion[]>;
  /** Reads every completed card payment in the text of a bank's e-mail (account numbers are masked before sending). */
  readMailPayments(text: string): Promise<MailPayment[]>;
  /** One chat turn with read-only tool calls (bounded rounds) until the model answers in text. */
  chat(history: ChatHistory, message: string, context: ChatContext, toolbox: ChatToolbox, onToolCall?: (name: string) => void, signal?: AbortSignal): Promise<ChatAnswer>;
}
