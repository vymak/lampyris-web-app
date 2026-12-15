/*
 * The AI repository and its settings for screens (Android: AppContainer.ai). One instance per browser tab; it does
 * not depend on the Firefly III connection.
 */
import { useSyncExternalStore } from 'react';
import { getAiRepository } from '@/data/ai';
import { isAiReady, type AiRepository, type AiSettings } from '@/domain/ai';

export function useAi(): AiRepository {
  return getAiRepository();
}

/** The AI settings as React state. */
export function useAiSettings(): AiSettings {
  const ai = getAiRepository();
  return useSyncExternalStore(
    (l) => ai.subscribe(l),
    () => ai.getSettings(),
    () => ai.getSettings(),
  );
}

/** A key and a model are set: the AI buttons and the chat are shown. */
export function useAiReady(): boolean {
  return isAiReady(useAiSettings());
}
