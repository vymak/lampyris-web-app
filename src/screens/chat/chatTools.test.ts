import { afterEach, describe, expect, it } from 'vitest';
import { hasText, setLanguageForTests, t } from '@/i18n/i18n';
import { CHAT_SUGGESTIONS, KNOWN_CHAT_TOOLS, chatProgressText, chatToolLabel, chatToolsUsedText } from './chatTools';

describe('chat tool labels', () => {
  afterEach(() => setLanguageForTests('cs'));

  it('every tool has its own label and unknown tools fall back to "your data"', () => {
    setLanguageForTests('en');
    const labels = KNOWN_CHAT_TOOLS.map(chatToolLabel);
    expect(new Set(labels).size).toBe(KNOWN_CHAT_TOOLS.length);
    expect(labels).not.toContain(t('chat_tool_other'));
    expect(chatToolLabel('get_summary')).toBe('the summary');
    expect(chatToolLabel('something_new')).toBe('your data');
  });

  it('lists the tools of an answer once each', () => {
    setLanguageForTests('en');
    expect(chatToolsUsedText([])).toBeNull();
    expect(chatToolsUsedText(['list_budgets', 'get_expenses_by_budget', 'list_budgets'])).toBe('Looked at: budgets, expenses by budget');
    expect(chatToolsUsedText(['x', 'y'])).toBe('Looked at: your data');
  });

  it('shows the running tool', () => {
    setLanguageForTests('en');
    expect(chatProgressText(null)).toBe('Thinking…');
    expect(chatProgressText('list_tags')).toBe('Reading tags…');
  });

  it('suggestions exist in both languages', () => {
    for (const lang of ['cs', 'en'] as const) {
      setLanguageForTests(lang);
      for (const key of CHAT_SUGGESTIONS) expect(hasText(key)).toBe(true);
    }
  });
});
