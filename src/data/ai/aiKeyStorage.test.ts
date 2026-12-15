/*
 * The browser storage of the AI settings (WebCrypto with an in-memory vault instead of IndexedDB) and the localized
 * error texts (Android: AiErrors.kt).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AiError } from '@/domain/ai';
import { FireflyError } from '@/domain/errors';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { type CryptoKeyVault, EMPTY_STORED_AI_SETTINGS, LocalStorageAiSettingsStore, WebCryptoAiKeyCipher } from './aiKeyStorage';
import { aiErrorMessage, aiErrorTitle, isAiKeyProblem } from './aiErrorMessages';
import { aiErrors } from './geminiErrors';
import { KEY } from './__fixtures__/support';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

function memoryVault(): CryptoKeyVault & { key: CryptoKey | null } {
  return {
    key: null,
    async get() {
      return this.key;
    },
    async put(key) {
      this.key = key;
    },
    async delete() {
      this.key = null;
    },
  };
}

beforeEach(() => setLanguageForTests('cs'));

describe('LocalStorageAiSettingsStore', () => {
  it('keeps everything under lampyris.ai and removes the entry when nothing is left', () => {
    const storage = new MemoryStorage();
    const store = new LocalStorageAiSettingsStore(storage);
    expect(store.read()).toEqual(EMPTY_STORED_AI_SETTINGS);
    store.update((s) => ({ ...s, encryptedKey: 'cipher', modelId: 'gemini-3.5-flash-lite', consentGiven: true }));
    expect(JSON.parse(storage.getItem('lampyris.ai')!)).toMatchObject({ encryptedKey: 'cipher', modelId: 'gemini-3.5-flash-lite', consentGiven: true });
    // The same object while nothing changed (a stable snapshot).
    expect(store.read()).toBe(store.read());
    store.update(() => EMPTY_STORED_AI_SETTINGS);
    expect(storage.getItem('lampyris.ai')).toBeNull();
    // The Firefly III settings are elsewhere and untouched.
    expect(storage.length).toBe(0);
  });

  it('ignores corrupted or foreign data', () => {
    const storage = new MemoryStorage();
    storage.setItem('lampyris.ai', '{"encryptedKey":5,"consentGiven":"yes","modelId":"m"}');
    expect(new LocalStorageAiSettingsStore(storage).read()).toEqual({ ...EMPTY_STORED_AI_SETTINGS, modelId: 'm' });
    storage.setItem('lampyris.ai', 'not json');
    expect(new LocalStorageAiSettingsStore(storage).read()).toEqual(EMPTY_STORED_AI_SETTINGS);
  });
});

describe('WebCryptoAiKeyCipher', () => {
  it('encrypts with a non-extractable AES-GCM key and forgets it on deleteKey', async () => {
    const vault = memoryVault();
    const cipher = new WebCryptoAiKeyCipher(vault);
    const stored = await cipher.encrypt(KEY);
    expect(stored).not.toContain(KEY);
    expect(vault.key?.extractable).toBe(false);
    expect(await cipher.decrypt(stored)).toBe(KEY);
    // A fresh IV every time.
    expect(await cipher.encrypt(KEY)).not.toBe(stored);

    await cipher.deleteKey();
    expect(await cipher.decrypt(stored)).toBeNull();
    expect(await cipher.decrypt('garbage')).toBeNull();
  });

  it('creates one key when two saves race', async () => {
    const vault = memoryVault();
    const cipher = new WebCryptoAiKeyCipher(vault);
    const [a, b] = await Promise.all([cipher.encrypt('one'), cipher.encrypt('two')]);
    expect(await cipher.decrypt(a)).toBe('one');
    expect(await cipher.decrypt(b)).toBe('two');
  });
});

describe('aiErrorMessage', () => {
  it('maps every kind like AiErrors.kt', () => {
    expect(aiErrorMessage(aiErrors.notConfigured())).toBe(t('ai_error_not_configured'));
    expect(aiErrorMessage(aiErrors.invalidKey())).toBe(t('ai_error_invalid_key'));
    expect(aiErrorMessage(aiErrors.permissionDenied('  Your   key leaked. '))).toBe(t('ai_error_with_detail', t('ai_error_permission'), 'Your key leaked.'));
    expect(aiErrorMessage(aiErrors.quotaExceeded(null))).toBe(t('ai_error_quota'));
    expect(aiErrorMessage(aiErrors.modelNotFound('gemini-9'))).toBe(t('ai_error_model_not_found', 'gemini-9'));
    expect(aiErrorMessage(aiErrors.blocked('SPII'))).toBe(t('ai_error_blocked', 'SPII'));
    expect(aiErrorMessage(aiErrors.unreadable('x'))).toBe(t('ai_error_unreadable'));
    expect(aiErrorMessage(aiErrors.network('TypeError'))).toBe(t('ai_error_network'));
    expect(aiErrorMessage(aiErrors.network('timeout', true))).toBe(t('ai_error_network_timeout'));
    expect(aiErrorMessage(aiErrors.server(503, 'overloaded'))).toBe(t('ai_error_server_unavailable', 503));
    expect(aiErrorMessage(aiErrors.server(400, 'bad'))).toBe(t('ai_error_with_detail', t('ai_error_server', 400), 'bad'));
    expect(aiErrorMessage(aiErrors.server(0, 'x'))).toBe(t('ai_error_server_unknown'));
    expect(aiErrorMessage(aiErrors.storage(new Error('x')))).toBe(t('web_settings_ai_error_storage'));
    expect(aiErrorMessage(FireflyError.notFound())).toBe(t('common_error_not_found'));
    const long = aiErrorMessage(aiErrors.permissionDenied('y'.repeat(500)));
    expect(long.endsWith('…')).toBe(true);
  });

  it('has a title for every kind and recognises key problems', () => {
    const kinds: AiError[] = [
      aiErrors.notConfigured(), aiErrors.invalidKey(), aiErrors.permissionDenied(null), aiErrors.quotaExceeded(null), aiErrors.modelNotFound('m'),
      aiErrors.blocked('SAFETY'), aiErrors.unreadable('x'), aiErrors.network('x'), aiErrors.server(500, null), aiErrors.storage(null),
    ];
    for (const e of kinds) {
      const title = aiErrorTitle(e);
      expect(title).not.toMatch(/^web_|^common_/);
      expect(title.length).toBeGreaterThan(0);
    }
    expect(aiErrorTitle(new Error('x'))).toBe(t('common_error_title'));
    expect(isAiKeyProblem(aiErrors.invalidKey())).toBe(true);
    expect(isAiKeyProblem(aiErrors.permissionDenied(null))).toBe(true);
    expect(isAiKeyProblem(aiErrors.notConfigured())).toBe(true);
    expect(isAiKeyProblem(aiErrors.quotaExceeded(null))).toBe(false);
  });
});
