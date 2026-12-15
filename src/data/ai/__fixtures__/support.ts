/*
 * Test support of the AI data layer: the SYNTHETIC Gemini fixtures of the Android tests
 * (app/src/test/resources/fixtures/gemini_*.json), an in-memory store, a reversible fake cipher and a fake Gemini
 * server that records requests. The real Gemini API is never called.
 */
import { readFileSync } from 'node:fs';
import type { AiKeyCipher, AiSettingsStore, StoredAiSettings } from '../aiKeyStorage';
import { EMPTY_STORED_AI_SETTINGS } from '../aiKeyStorage';
import { GeminiAiRepository } from '../geminiAiRepository';

export const KEY = 'AQ.test-key_0123456789';
export const NBSP = ' ';

export function fixtureText(name: string): string {
  return readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
}

export class MemoryStore implements AiSettingsStore {
  state: StoredAiSettings = EMPTY_STORED_AI_SETTINGS;
  fail = false;
  read(): StoredAiSettings {
    return this.state;
  }
  update(transform: (current: StoredAiSettings) => StoredAiSettings): void {
    if (this.fail) throw new Error('disk full');
    this.state = transform(this.state);
  }
  subscribe(): () => void {
    return () => {};
  }
}

/** Reversible stand-in for the WebCrypto cipher; "garbage" cannot be decrypted. */
export class FakeCipher implements AiKeyCipher {
  encryptCalls = 0;
  deleted = false;
  static encode(plain: string): string {
    return 'enc:' + Buffer.from([...plain].reverse().join(''), 'utf8').toString('base64');
  }
  async encrypt(plain: string): Promise<string> {
    this.encryptCalls++;
    return FakeCipher.encode(plain);
  }
  async decrypt(stored: string): Promise<string | null> {
    if (!stored.startsWith('enc:')) return null;
    return [...Buffer.from(stored.slice(4), 'base64').toString('utf8')].reverse().join('');
  }
  async deleteKey(): Promise<void> {
    this.deleted = true;
  }
}

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  bodyText: string;
  init: RequestInit;
}

type Answer = Response | Error;

/** Answers queued responses in order and records every request. */
export class FakeGemini {
  readonly requests: RecordedRequest[] = [];
  private readonly queue: Answer[] = [];
  count = 0;

  enqueue(body: string, status = 200, contentType = 'application/json; charset=UTF-8'): this {
    this.queue.push(new Response(body, { status, headers: { 'Content-Type': contentType } }));
    return this;
  }

  enqueueFixture(name: string, status = 200): this {
    return this.enqueue(fixtureText(name), status);
  }

  enqueueError(error: Error): this {
    this.queue.push(error);
    return this;
  }

  take(): RecordedRequest {
    const r = this.requests.shift();
    if (!r) throw new Error('Missing request');
    return r;
  }

  readonly fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    this.count++;
    this.requests.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: new Headers(init.headers),
      bodyText: typeof init.body === 'string' ? init.body : '',
      init,
    });
    const next = this.queue.shift();
    if (!next) throw new TypeError('Unexpected request');
    if (next instanceof Error) throw next;
    return next;
  };
}

/** The key travels only in the x-goog-api-key header: never in the URL and never in the body. */
export function keyOnlyInHeader(request: RecordedRequest): boolean {
  return (
    request.headers.get('x-goog-api-key') === KEY &&
    !request.url.toString().includes(KEY) &&
    request.url.searchParams.get('key') === null &&
    !request.bodyText.includes(KEY) &&
    request.headers.get('authorization') === null &&
    request.init.redirect === 'error' &&
    request.init.credentials === 'omit'
  );
}

export const BASE_URL = 'https://gemini.test/v1beta/';

export function testRepository(gemini: FakeGemini, store: MemoryStore, cipher: FakeCipher, today = '2026-12-10'): GeminiAiRepository {
  return new GeminiAiRepository({ store, cipher, fetch: gemini.fetch, baseUrl: BASE_URL, today: () => today, retryDelayMs: 1 });
}

export function configured(store: MemoryStore, modelId: string | null = 'gemini-3.5-flash-lite', extra: Partial<StoredAiSettings> = {}): void {
  store.state = {
    ...EMPTY_STORED_AI_SETTINGS,
    encryptedKey: FakeCipher.encode(KEY),
    modelId,
    modelDisplayName: modelId ? 'Gemini 3.5 Flash-Lite' : null,
    consentGiven: true,
    textEntryConsentGiven: true,
    ...extra,
  };
}

/** The rejection of [promise] (fails when it resolves). */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => {
      throw new Error(`Expected a rejection, got ${JSON.stringify(value)}`);
    },
    (e: unknown) => e,
  );
}

export const jsonOf = (request: RecordedRequest) => JSON.parse(request.bodyText) as Record<string, any>;
