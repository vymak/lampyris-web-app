/*
 * The chat side panel's knowledge of the current screen (web only): a short description of what is open, sent with
 * every question (ChatContext.screen), and questions that fit the screen, offered in the empty panel.
 */
import { pick } from '@/i18n/i18n';
import type { ScreenEntry } from '@/ui/screenContext';

const MAX_NAME = 80;
const clip = (text: string) => (text.length > MAX_NAME ? `${text.slice(0, MAX_NAME - 1)}…` : text);
const quote = (text: string) => pick(`„${clip(text)}“`, `"${clip(text)}"`);

/** The kind of screen a path shows, for the suggestions and the description. */
export type ScreenKind =
  | 'dashboard' | 'transactions' | 'transaction' | 'accounts' | 'account' | 'budgets' | 'budget' | 'categories' | 'category'
  | 'tags' | 'tag' | 'subscriptions' | 'subscription' | 'piggy-banks' | 'piggy-bank' | 'recurrences' | 'recurrence'
  | 'insights' | 'monthly' | 'cash-flow' | 'spending-calendar' | 'budget-plan' | 'other';

const DETAILS: [prefix: string, list: ScreenKind, detail: ScreenKind][] = [
  ['/transactions', 'transactions', 'transaction'],
  ['/accounts', 'accounts', 'account'],
  ['/budgets', 'budgets', 'budget'],
  ['/categories', 'categories', 'category'],
  ['/tags', 'tags', 'tag'],
  ['/subscriptions', 'subscriptions', 'subscription'],
  ['/piggy-banks', 'piggy-banks', 'piggy-bank'],
  ['/recurrences', 'recurrences', 'recurrence'],
];

const PAGES: Record<string, ScreenKind> = {
  '/': 'dashboard',
  '/insights': 'insights',
  '/monthly': 'monthly',
  '/cash-flow': 'cash-flow',
  '/spending-calendar': 'spending-calendar',
  '/budget-plan': 'budget-plan',
};

/** The kind of the screen at [pathname]; an editor ("/new", "…/edit") or another page is "other". */
export function screenKindOf(pathname: string): ScreenKind {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PAGES[path]) return PAGES[path];
  for (const [prefix, list, detail] of DETAILS) {
    if (path === prefix) return list;
    if (path.startsWith(`${prefix}/`)) {
      const rest = path.slice(prefix.length + 1).split('/');
      return rest.length === 1 && rest[0] !== 'new' && rest[0] !== '' ? detail : 'other';
    }
  }
  return 'other';
}

/** The list filters worth telling the AI (the transaction search, a period, an account tab). */
function filtersOf(search: string): string[] {
  const params = new URLSearchParams(search);
  const out: string[] = [];
  const q = params.get('q');
  if (q) out.push(pick(`hledání ${quote(q)}`, `search ${quote(q)}`));
  const period = params.get('period');
  if (period) out.push(pick(`období ${period}`, `period ${period}`));
  const type = params.get('type');
  if (type) out.push(pick(`typ ${type}`, `type ${type}`));
  const tab = params.get('tab');
  if (tab) out.push(pick(`karta ${tab}`, `tab ${tab}`));
  return out;
}

/**
 * What the user has open, in the UI language: the main screen's title (and subtitle), the detail beside it and an
 * open editor, with the address and filters. Null on the chat's own page or when nothing is registered.
 */
export function describeScreen(pathname: string, search: string, screens: ScreenEntry[]): string | null {
  if (pathname === '/chat' || screens.length === 0) return null;
  const parts: string[] = [];
  const main = screens.find((s) => s.kind === 'page' || s.kind === 'master');
  const pane = screens.find((s) => s.kind === 'pane');
  const sheet = screens.find((s) => s.kind === 'sheet');
  const named = (s: ScreenEntry) => (s.subtitle ? `${quote(s.title)} (${clip(s.subtitle)})` : quote(s.title));
  if (main) parts.push(pick(`obrazovka ${named(main)}`, `the screen ${named(main)}`));
  if (pane) parts.push(pick(`vedle ní otevřený detail ${named(pane)}`, `with the detail ${named(pane)} open beside it`));
  if (sheet) parts.push(pick(`nad tím editor ${named(sheet)}`, `with the editor ${named(sheet)} over it`));
  const filters = filtersOf(search);
  const where = [pathname, ...filters].join(', ');
  return `${parts.join(', ')} [${where}]`;
}

/** Text keys of questions that fit [kind] (asked about what is open); empty for the general suggestions only. */
export function screenSuggestions(kind: ScreenKind): string[] {
  switch (kind) {
    case 'account':
      return ['web_chat_s_account_balance', 'web_chat_s_account_spending'];
    case 'accounts':
      return ['web_chat_s_accounts_net_worth'];
    case 'budget':
      return ['web_chat_s_budget_month', 'web_chat_s_budget_year'];
    case 'budgets':
      return ['web_chat_s_budgets_over'];
    case 'category':
      return ['web_chat_s_category_trend', 'web_chat_s_category_biggest'];
    case 'categories':
      return ['web_chat_s_categories_change'];
    case 'tag':
      return ['web_chat_s_tag_total'];
    case 'transaction':
      return ['web_chat_s_transaction_similar'];
    case 'transactions':
      return ['web_chat_s_transactions_summary'];
    case 'subscriptions':
    case 'subscription':
      return ['web_chat_s_subscriptions_cost'];
    case 'piggy-banks':
    case 'piggy-bank':
      return ['web_chat_s_piggy_pace'];
    case 'recurrences':
    case 'recurrence':
      return ['web_chat_s_recurrences_month'];
    case 'insights':
    case 'monthly':
    case 'spending-calendar':
      return ['web_chat_s_spending_unusual'];
    case 'cash-flow':
      return ['web_chat_s_cash_flow_trend'];
    case 'budget-plan':
      return ['web_chat_s_plan_average'];
    default:
      return [];
  }
}
