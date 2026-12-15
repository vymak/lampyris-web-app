/*
 * The AI data layer (Android: data/ai). Screens use it through src/app/ai.ts (useAi, useAiSettings, useAiReady).
 *
 * - getAiRepository(): the one AiRepository of this browser tab (Gemini API with the user's own key, settings in
 *   localStorage, the key encrypted with a non-extractable AES key in IndexedDB).
 * - createChatToolbox(source): the chat's read-only tools over the current data source (server or demo).
 * - aiErrorMessage(e) / aiErrorTitle(e): localized texts for AiError (and the general ones for anything else).
 */
import type { AiRepository, ChatToolbox } from '@/domain/ai';
import type { DataSource } from '@/domain/repository';
import { type CryptoKeyVault, LocalStorageAiSettingsStore, WebCryptoAiKeyCipher, indexedDbVault } from './aiKeyStorage';
import { createFireflyChatToolbox } from './chatTools';
import { GeminiAiRepository } from './geminiAiRepository';

export { aiErrorMessage, aiErrorTitle } from './aiErrorMessages';

let instance: AiRepository | null = null;

/** The AI repository of this tab (created on first use). */
export function getAiRepository(): AiRepository {
  instance ??= new GeminiAiRepository({ store: new LocalStorageAiSettingsStore(usableLocalStorage()), cipher: new WebCryptoAiKeyCipher(usableVault()) });
  return instance;
}

/** The chat's read-only tools over [source]; nothing in the chat can write to Firefly III. */
export function createChatToolbox(source: DataSource): ChatToolbox {
  return createFireflyChatToolbox(source);
}

/** localStorage, or a tab-only stand-in where it is missing or blocked (the settings then last until a reload). */
function usableLocalStorage(): Storage {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.getItem('lampyris.ai');
      return localStorage;
    }
  } catch {
    // blocked (privacy settings)
  }
  return memoryStorage();
}

function usableVault(): CryptoKeyVault {
  if (typeof indexedDB !== 'undefined') return indexedDbVault;
  let key: CryptoKey | null = null;
  return {
    get: async () => key,
    put: async (k) => {
      key = k;
    },
    delete: async () => {
      key = null;
    },
  };
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, String(v));
    },
  };
}
