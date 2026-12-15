/*
 * Pure logic of the AI section and its key sheet (Android: AiSettingsViewModel.kt, AiKeySheet.kt): the key field
 * checks, the model preselection and description, and the sheet's state transitions. The typed key lives only in the
 * sheet's state, in memory, and is dropped when the sheet closes.
 */
import type { AiModel } from '@/domain/ai';

/** Google AI Studio page where the user creates an API key. */
export const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey';

/** Gemini API terms (data use, age limit). */
export const GEMINI_TERMS_URL = 'https://aistudio.google.com/docs/terms';

/** Longest text the key field takes; anything longer is not an API key (a whole paragraph pasted by mistake). */
export const MAX_AI_KEY_LENGTH = 512;

/** Which flow the sheet runs. */
export type AiSheetMode = 'ADD_KEY' | 'CHANGE_KEY' | 'CHANGE_MODEL';
export type AiSheetStep = 'KEY' | 'MODEL';

/** Message under the key field. The key format is not documented, so only what can never be a key is rejected. */
export type AiKeyFieldMessage = 'EMPTY' | 'INVALID_CHARACTERS' | 'TOO_LONG' | 'CLIPBOARD_EMPTY';

export const KEY_FIELD_TEXT: Record<AiKeyFieldMessage | 'NONE', string> = {
  NONE: 'ai_key_supporting',
  EMPTY: 'ai_key_error_empty',
  INVALID_CHARACTERS: 'ai_key_error_characters',
  TOO_LONG: 'ai_key_error_too_long',
  CLIPBOARD_EMPTY: 'ai_clipboard_empty',
};

/** The key without whitespace: copying from a browser often adds spaces or a line break around it. */
export const sanitizeAiKey = (value: string) => value.replace(/\s/g, '');

/** Local check of a sanitized key: empty, too long, or with characters that cannot be sent in an HTTP header. */
export function aiKeyFieldMessage(key: string): AiKeyFieldMessage | null {
  if (key === '') return 'EMPTY';
  if (key.length > MAX_AI_KEY_LENGTH) return 'TOO_LONG';
  if (/[^!-~]/.test(key)) return 'INVALID_CHARACTERS';
  return null;
}

/** Model preselected in the picker: [preferredId] when it is listed, else the first (recommended) one. */
export function preselectModel(models: readonly AiModel[], preferredId: string | null | undefined): string | null {
  return models.find((m) => m.id === preferredId)?.id ?? models[0]?.id ?? null;
}

/** gemini-<version>-<name>[-...] without "flash", e.g. gemini-4-hydrogen, gemini-4-carbon-preview. */
const LARGE_MODEL = /^gemini-\d+(\.\d+)?-[a-z]+(-.*)?$/;

/**
 * Key of a short description of a model family by its id: Flash-Lite, Flash, or the larger models (Pro and the named
 * Gemini 4 models); null for ids that fit none of them. Google's own descriptions are English only.
 */
export function modelDescriptionKey(modelId: string): string | null {
  const id = modelId.toLowerCase();
  if (id.includes('flash-lite')) return 'ai_model_desc_flash_lite';
  if (id.includes('flash')) return 'ai_model_desc_flash';
  if (id.split(/[-.]/).includes('pro') || LARGE_MODEL.test(id)) return 'ai_model_desc_large';
  return null;
}

/** The open sheet. */
export interface AiSheetState {
  mode: AiSheetMode;
  step: AiSheetStep;
  key: string;
  keyMessage: AiKeyFieldMessage | null;
  /** models.list with the typed key is running. */
  verifying: boolean;
  /** Models for the saved key are loading (CHANGE_MODEL). */
  loadingModels: boolean;
  /** Usable models, the recommended one first. */
  models: AiModel[];
  selectedModelId: string | null;
  /** saveKey / setModel (with its smoke test) is running; the sheet cannot be closed meanwhile. */
  saving: boolean;
  /** Last failure of verifying the key, loading the models or saving. */
  error: unknown;
}

export function initialSheet(mode: AiSheetMode, currentModelId: string | null = null): AiSheetState {
  return {
    mode,
    step: mode === 'CHANGE_MODEL' ? 'MODEL' : 'KEY',
    key: '',
    keyMessage: null,
    verifying: false,
    loadingModels: false,
    models: [],
    selectedModelId: mode === 'CHANGE_MODEL' ? currentModelId : null,
    saving: false,
    error: null,
  };
}

export const sheetBusy = (s: AiSheetState) => s.verifying || s.saving;
export const selectedModel = (s: AiSheetState) => s.models.find((m) => m.id === s.selectedModelId) ?? null;

export function withKeyTyped(s: AiSheetState, value: string): AiSheetState {
  if (value.length > MAX_AI_KEY_LENGTH || sheetBusy(s) || s.step !== 'KEY') return s;
  return { ...s, key: value, keyMessage: null, error: null };
}

/** Text from the clipboard, cleaned of whitespace; null or blank when the clipboard holds no text. */
export function withKeyPasted(s: AiSheetState, value: string | null): AiSheetState {
  if (sheetBusy(s) || s.step !== 'KEY') return s;
  const key = sanitizeAiKey(value ?? '');
  if (!key) return { ...s, keyMessage: 'CLIPBOARD_EMPTY', error: null };
  if (key.length > MAX_AI_KEY_LENGTH) return { ...s, keyMessage: 'TOO_LONG', error: null };
  return { ...s, key, keyMessage: null, error: null };
}

export function withModelSelected(s: AiSheetState, modelId: string): AiSheetState {
  if (sheetBusy(s) || !s.models.some((m) => m.id === modelId)) return s;
  return { ...s, selectedModelId: modelId, error: null };
}

/** From the model step back to the key (add / change key only); the typed key stays. */
export function backToKey(s: AiSheetState): AiSheetState {
  if (sheetBusy(s) || s.mode === 'CHANGE_MODEL' || s.step !== 'MODEL') return s;
  return { ...s, step: 'KEY', models: [], selectedModelId: null, error: null };
}

/** The key error styling: a local problem (not the clipboard note) or an error a new key can fix. */
export const keyFieldInError = (s: AiSheetState, keyProblem: boolean) => (s.keyMessage !== null && s.keyMessage !== 'CLIPBOARD_EMPTY') || keyProblem;
