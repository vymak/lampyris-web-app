/*
 * The app's keyboard shortcuts (web only), in one place for the handlers (CommandLayer, Screen), the palette's hints
 * and the help dialog. G then P/T/U/R follow the Czech names: Přehled, Transakce, Účty, Rozpočty.
 */
export const SHORTCUTS = {
  palette: 'mod+k',
  search: '/',
  newTransaction: 'n',
  help: '?',
  chat: 'c',
  goDashboard: 'g p',
  goTransactions: 'g t',
  goAccounts: 'g u',
  goBudgets: 'g r',
  close: 'escape',
  save: 'mod+enter',
} as const;

/** The palette's navigation entries (drawer keys, AppShell) that have a G shortcut. */
export const GO_SHORTCUTS: Record<string, string> = {
  dashboard: SHORTCUTS.goDashboard,
  transactions: SHORTCUTS.goTransactions,
  accounts: SHORTCUTS.goAccounts,
  budgets: SHORTCUTS.goBudgets,
};
