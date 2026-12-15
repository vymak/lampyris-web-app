/*
 * What the AI looked at, as shown in "Čtu …" and "Prohlédnuto: …" (Android: ChatScreen.toolLabelRes). The names are
 * the tool names of the chat toolbox (Android: FireflyChatTools).
 */
import { t } from '@/i18n/i18n';

const TOOL_LABELS: Record<string, string> = {
  list_accounts: 'chat_tool_list_accounts',
  get_summary: 'chat_tool_get_summary',
  get_expenses_by_category: 'chat_tool_get_expenses_by_category',
  get_expenses_by_budget: 'chat_tool_get_expenses_by_budget',
  get_income_expense_history: 'chat_tool_get_income_expense_history',
  list_budgets: 'chat_tool_list_budgets',
  list_categories: 'chat_tool_list_categories',
  list_transactions: 'chat_tool_list_transactions',
  search_transactions: 'chat_tool_search_transactions',
  list_subscriptions: 'chat_tool_list_subscriptions',
  list_piggy_banks: 'chat_tool_list_piggy_banks',
  list_tags: 'chat_tool_list_tags',
};

export const KNOWN_CHAT_TOOLS = Object.keys(TOOL_LABELS);

/** The label of a tool, lower case; an unknown tool is "your data". */
export function chatToolLabel(name: string): string {
  return t(TOOL_LABELS[name] ?? 'chat_tool_other');
}

/** "Prohlédnuto: výdaje podle kategorií, rozpočty" for the tools of one answer (labels without duplicates). */
export function chatToolsUsedText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const labels = [...new Set(names.map(chatToolLabel))];
  return t('chat_used', labels.join(', '));
}

/** The progress line while an answer is prepared: "Přemýšlím…" or "Čtu rozpočty…". */
export function chatProgressText(activeTool: string | null): string {
  return activeTool == null ? t('chat_thinking') : t('chat_reading', chatToolLabel(activeTool));
}

/** The suggested questions of the empty chat, in the Android order. */
export const CHAT_SUGGESTIONS = ['chat_suggestion_month', 'chat_suggestion_categories', 'chat_suggestion_budgets', 'chat_suggestion_subscriptions'];
