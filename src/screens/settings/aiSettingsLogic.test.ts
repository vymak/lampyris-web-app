/*
 * The AI settings logic, ported from the Android AiSettingsViewModel (key field checks, model preselection, sheet
 * transitions) and AiKeySheet (model descriptions).
 */
import { describe, expect, it } from 'vitest';
import type { AiModel } from '@/domain/ai';
import { hasText, setLanguageForTests } from '@/i18n/i18n';
import {
  KEY_FIELD_TEXT, MAX_AI_KEY_LENGTH, aiKeyFieldMessage, backToKey, initialSheet, keyFieldInError, modelDescriptionKey, preselectModel,
  sanitizeAiKey, selectedModel, withKeyPasted, withKeyTyped, withModelSelected,
} from './aiSettingsLogic';

const models: AiModel[] = [
  { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', recommended: true },
  { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' },
];

describe('key field', () => {
  it('cleans whitespace and rejects only what can never be a key', () => {
    expect(sanitizeAiKey(' AQ.abc \n def\t')).toBe('AQ.abcdef');
    expect(aiKeyFieldMessage('')).toBe('EMPTY');
    expect(aiKeyFieldMessage('a'.repeat(MAX_AI_KEY_LENGTH + 1))).toBe('TOO_LONG');
    expect(aiKeyFieldMessage('klíč')).toBe('INVALID_CHARACTERS');
    expect(aiKeyFieldMessage('AQ.test-key_0123456789')).toBeNull();
  });

  it('has a text for every message in both languages', () => {
    for (const lang of ['cs', 'en'] as const) {
      setLanguageForTests(lang);
      for (const key of Object.values(KEY_FIELD_TEXT)) expect(hasText(key), key).toBe(true);
    }
    setLanguageForTests('cs');
  });

  it('takes typed and pasted keys only while the key step is idle', () => {
    let sheet = initialSheet('ADD_KEY');
    sheet = withKeyTyped(sheet, 'abc');
    expect(sheet.key).toBe('abc');
    expect(withKeyTyped(sheet, 'x'.repeat(MAX_AI_KEY_LENGTH + 1)).key).toBe('abc');
    expect(withKeyTyped({ ...sheet, verifying: true }, 'other').key).toBe('abc');

    expect(withKeyPasted(sheet, '  AQ.key \n').key).toBe('AQ.key');
    expect(withKeyPasted(sheet, null)).toMatchObject({ key: 'abc', keyMessage: 'CLIPBOARD_EMPTY' });
    expect(withKeyPasted(sheet, 'y'.repeat(MAX_AI_KEY_LENGTH + 1))).toMatchObject({ key: 'abc', keyMessage: 'TOO_LONG' });
    expect(withKeyPasted({ ...sheet, step: 'MODEL' }, 'AQ.key').key).toBe('abc');

    // The clipboard note is not an error of the field.
    expect(keyFieldInError({ ...sheet, keyMessage: 'CLIPBOARD_EMPTY' }, false)).toBe(false);
    expect(keyFieldInError({ ...sheet, keyMessage: 'EMPTY' }, false)).toBe(true);
    expect(keyFieldInError(sheet, true)).toBe(true);
  });
});

describe('model step', () => {
  it('preselects the preferred model when listed, else the first', () => {
    expect(preselectModel(models, 'gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
    expect(preselectModel(models, 'gemini-9')).toBe('gemini-3.5-flash-lite');
    expect(preselectModel(models, null)).toBe('gemini-3.5-flash-lite');
    expect(preselectModel([], 'x')).toBeNull();
  });

  it('starts the change-model flow on the model step with the current model', () => {
    const sheet = initialSheet('CHANGE_MODEL', 'gemini-4-hydrogen');
    expect(sheet.step).toBe('MODEL');
    expect(sheet.selectedModelId).toBe('gemini-4-hydrogen');
    expect(initialSheet('ADD_KEY', 'gemini-4-hydrogen')).toMatchObject({ step: 'KEY', selectedModelId: null });
  });

  it('selects only listed models and goes back to the key keeping it', () => {
    const sheet = { ...initialSheet('ADD_KEY'), key: 'AQ.key', step: 'MODEL' as const, models, selectedModelId: models[0].id };
    expect(withModelSelected(sheet, 'gemini-4-hydrogen').selectedModelId).toBe('gemini-4-hydrogen');
    expect(withModelSelected(sheet, 'gemini-9').selectedModelId).toBe(models[0].id);
    expect(withModelSelected({ ...sheet, saving: true }, 'gemini-4-hydrogen').selectedModelId).toBe(models[0].id);
    expect(selectedModel(sheet)?.displayName).toBe('Gemini 3.5 Flash-Lite');

    const back = backToKey(sheet);
    expect(back).toMatchObject({ step: 'KEY', key: 'AQ.key', models: [], selectedModelId: null });
    // Not in the change-model flow, not while saving.
    expect(backToKey({ ...sheet, mode: 'CHANGE_MODEL' }).step).toBe('MODEL');
    expect(backToKey({ ...sheet, saving: true }).step).toBe('MODEL');
  });

  it('describes the model families', () => {
    expect(modelDescriptionKey('gemini-3.5-flash-lite')).toBe('ai_model_desc_flash_lite');
    expect(modelDescriptionKey('gemini-3.8-flash')).toBe('ai_model_desc_flash');
    expect(modelDescriptionKey('gemini-flash-latest')).toBe('ai_model_desc_flash');
    expect(modelDescriptionKey('gemini-2.5-pro')).toBe('ai_model_desc_large');
    expect(modelDescriptionKey('gemini-4-hydrogen')).toBe('ai_model_desc_large');
    expect(modelDescriptionKey('gemini-4.1-hydrogen-preview')).toBe('ai_model_desc_large');
    expect(modelDescriptionKey('gemini-exp-1206')).toBeNull();
  });
});
