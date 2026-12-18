/*
 * The command palette (web only; Ctrl+K / ⌘K, the search button of the side menu and of the Overview's top bar): one
 * field and grouped results, keyboard first.
 *
 * - Empty: recent items, the actions and every page of the side menu.
 * - Typing: actions, pages and the loaded records (accounts with balances, categories, budgets, tags, piggy banks,
 *   subscriptions, rules), matched without diacritics and ranked (paletteLogic.ts); transactions through the
 *   server's search (Firefly III syntax works as typed), debounced, with "Show all results" opening the list with ?q=.
 * - ↑/↓ move, Enter opens, Tab / Shift+Tab jump between groups, Esc (or Ctrl+K again) closes.
 * - Accessible as a modal dialog with a combobox and a grouped listbox (aria-activedescendant); amounts follow Hide
 *   amounts (MoneyText).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useData } from '@/app/data';
import { paths } from '@/app/paths';
import { useWebConfig } from '@/app/App';
import { emailSyncState, useImapSetup } from '@/data/imapSettings';
import { updateSettings, useSettings } from '@/data/settings';
import type { Money, Page, TransactionGroup, TransactionType } from '@/domain/models';
import { counterpartyText, displayTitle, totalAmount } from '@/domain/transactions';
import { formatDateShort } from '@/format/date';
import { dateOf } from '@/lib/dates';
import { language, t } from '@/i18n/i18n';
import { Icon, type IconName } from '@/ui/Icon';
import { IconButton } from '@/ui/components/Buttons';
import { MoneyText } from '@/ui/components/Money';
import { TransactionTypeIcon } from '@/ui/components/TransactionList';
import { errorMessage } from '@/ui/components/errors';
import { transactionTypeIcon, transactionTypeLabel } from '@/ui/components/labels';
import { dataSourceKey } from '@/screens/templates/templateStore';
import { ENTITY_KINDS, paletteCache, transactionsSearchPath, type EntityKind, type EntityLoad, type PaletteEntity } from './paletteData';
import { groupJump, highlightParts, matchItem, orderGroups, rankItems, searchesTransactions, type Range } from './paletteLogic';
import { closeOverlay, openShortcutsHelp, openSignOut, recentItems, rememberRecent, type RecentEntry } from './paletteStore';
import { signOutNow } from './signOut';
import { GO_SHORTCUTS, SHORTCUTS } from './shortcuts';
import { ShortcutKeys } from './ShortcutKeys';
import './palette.css';

/** A page of the side menu (AppShell's drawer). */
export interface PaletteNavGroup {
  key: string;
  title: string | null;
  items: { key: string; path: string; label: string; icon: IconName }[];
}

type GroupKey = 'recent' | 'actions' | 'navigation' | EntityKind | 'transactions';

interface Option {
  /** Unique in the list; also the recent-items key. */
  key: string;
  title: string;
  ranges: Range[];
  subtitle?: string | null;
  icon?: IconName;
  /** A transaction's type icon instead of [icon]. */
  txType?: TransactionType;
  shortcut?: string;
  money?: (Money & { type?: TransactionType }) | null;
  /** What "recent" remembers; null = nothing. */
  recent: RecentEntry | null;
  run: () => void;
}

interface Group {
  key: GroupKey;
  title: string;
  options: Option[];
  best: number;
  /** Shown under the options (loading, an error). */
  note?: ReactNode;
}

const SEARCH_DEBOUNCE_MS = 250;
const PER_ENTITY = 5;
const TRANSACTIONS_SHOWN = 5;

const ENTITY_TITLE: Record<EntityKind, string> = {
  account: 'common_accounts',
  category: 'common_categories',
  budget: 'common_budgets',
  tag: 'common_tags',
  piggy: 'common_piggy_banks',
  subscription: 'more_subscriptions',
  recurrence: 'more_recurrences',
  template: 'templates_title',
  counterparty: 'web_palette_group_counterparties',
  group: 'more_object_groups',
  rule: 'more_rules',
};

interface ActionDef {
  id: string;
  title: string;
  subtitle?: string | null;
  icon: IconName;
  shortcut?: string;
  keywords?: string[];
  /** Opens a page (remembered as recent) or does something. */
  run: () => void;
}

function useActions(): ActionDef[] {
  const navigate = useNavigate();
  const settings = useSettings();
  const config = useWebConfig();
  const imap = useImapSetup();
  const hide = settings.hideAmounts;
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme !== 'light';
  const emailReady = emailSyncState(config.imap) === 'on' && !!imap.mailbox && imap.rules.length > 0;
  const server = settings.connectionMode === 'server';
  const go = (to: string) => () => void navigate(to);
  return [
    {
      id: 'new_withdrawal',
      title: t('editor_title_new_withdrawal'),
      icon: transactionTypeIcon('WITHDRAWAL'),
      shortcut: SHORTCUTS.newTransaction,
      keywords: [t('tx_add')],
      run: go(paths.newTransaction({ type: 'WITHDRAWAL' })),
    },
    { id: 'new_deposit', title: t('editor_title_new_deposit'), icon: transactionTypeIcon('DEPOSIT'), keywords: [t('tx_add')], run: go(paths.newTransaction({ type: 'DEPOSIT' })) },
    { id: 'new_transfer', title: t('editor_title_new_transfer'), icon: transactionTypeIcon('TRANSFER'), keywords: [t('tx_add')], run: go(paths.newTransaction({ type: 'TRANSFER' })) },
    { id: 'import', title: t('web_import_more_title'), icon: 'UploadFile', run: go(paths.import()) },
    { id: 'receipts', title: t('web_palette_receipts'), icon: 'Receipt', run: go(paths.receipts()) },
    ...(emailReady ? [{ id: 'email_sync', title: t('web_imap_sync'), icon: 'Sync' as IconName, run: go(`${paths.import()}?email=1`) }] : []),
    { id: 'report', title: t('web_report_palette'), icon: 'PictureAsPdf', run: go(paths.export({ format: 'pdf' })) },
    { id: 'settings', title: t('common_settings'), icon: 'Settings', run: go(paths.settings()) },
    server
      ? { id: 'sign_out', title: t('web_palette_sign_out'), icon: 'Logout', run: openSignOut }
      : { id: 'connect_server', title: t('settings_connect_own_server'), icon: 'AddLink', run: () => void signOutNow() },
    {
      id: 'toggle_amounts',
      title: t(hide ? 'common_show_amounts' : 'common_hide_amounts'),
      subtitle: t(hide ? 'web_palette_amounts_hidden' : 'web_palette_amounts_shown'),
      icon: hide ? 'Visibility' : 'VisibilityOff',
      run: () => updateSettings({ hideAmounts: !hide }),
    },
    {
      id: 'toggle_theme',
      title: t('web_palette_theme'),
      subtitle: t(dark ? 'web_palette_theme_to_light' : 'web_palette_theme_to_dark'),
      icon: dark ? 'LightMode' : 'DarkMode',
      keywords: [t('settings_theme')],
      run: () => updateSettings({ themeMode: dark ? 'light' : 'dark' }),
    },
    { id: 'shortcuts', title: t('web_palette_shortcuts'), icon: 'Keyboard', shortcut: SHORTCUTS.help, run: openShortcutsHelp },
  ];
}

type TxState = { query: string; status: 'loading' | 'success' | 'error'; page?: Page<TransactionGroup>; error?: unknown } | null;

export function CommandPalette({ pages }: { pages: PaletteNavGroup[] }) {
  const source = useData();
  const navigate = useNavigate();
  const actions = useActions();
  const sourceKey = dataSourceKey();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [recent] = useState(() => recentItems(sourceKey));

  // The records: loaded once per session (paletteData.ts).
  const [entities, setEntities] = useState<EntityLoad | null>(null);
  useEffect(() => {
    let live = true;
    void paletteCache(source)
      .entities()
      .then((r) => live && setEntities(r));
    return () => {
      live = false;
    };
  }, [source]);

  // Transactions: the server's search after a pause; the answer to an older query is ignored.
  const [tx, setTx] = useState<TxState>(null);
  const trimmed = query.trim();
  useEffect(() => {
    if (!searchesTransactions(trimmed)) {
      setTx(null);
      return;
    }
    let live = true;
    setTx((prev) => ({ query: trimmed, status: 'loading', page: prev?.page }));
    const timer = window.setTimeout(() => {
      paletteCache(source)
        .searchTransactions(trimmed)
        .then(
          (page) => live && setTx({ query: trimmed, status: 'success', page }),
          (error: unknown) => live && setTx({ query: trimmed, status: 'error', error }),
        );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [trimmed, source]);

  // Body scroll lock and focus back where it was.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const run = (option: Option) => {
    if (option.recent) rememberRecent(sourceKey, option.recent);
    closeOverlay();
    option.run();
  };

  const groups = useMemo<Group[]>(() => {
    const actionOption = (a: ActionDef, ranges: Range[] = []): Option => ({
      key: `action:${a.id}`,
      title: a.title,
      ranges,
      subtitle: a.subtitle,
      icon: a.icon,
      shortcut: a.shortcut,
      recent: { key: `action:${a.id}`, title: a.title, icon: a.icon },
      run: a.run,
    });
    const navItems = pages.flatMap((g) => g.items.map((item) => ({ ...item, group: g.title })));
    const navOption = (item: (typeof navItems)[number], ranges: Range[] = []): Option => ({
      key: `page:${item.path}`,
      title: item.label,
      ranges,
      subtitle: item.group,
      icon: item.icon,
      shortcut: GO_SHORTCUTS[item.key],
      recent: { key: `page:${item.path}`, title: item.label, subtitle: item.group, icon: item.icon, path: item.path },
      run: () => void navigate(item.path),
    });
    const entityOption = (e: PaletteEntity, ranges: Range[] = []): Option => ({
      key: `${e.kind}:${e.id}`,
      title: e.title,
      ranges,
      subtitle: e.subtitle,
      icon: e.icon,
      money: e.money,
      recent: { key: `${e.kind}:${e.id}`, title: e.title, subtitle: e.subtitle, icon: e.icon, path: e.path },
      run: () => void navigate(e.path),
    });

    if (!trimmed) {
      const byAction = new Map(actions.map((a) => [`action:${a.id}`, a]));
      const recentOptions = recent.flatMap<Option>((r) => {
        const action = byAction.get(r.key);
        if (action) return [actionOption(action)];
        if (!r.path) return [];
        const path = r.path;
        return [{ key: r.key, title: r.title, ranges: [], subtitle: r.subtitle, icon: r.icon, recent: r, run: () => void navigate(path) }];
      });
      return [
        { key: 'recent', title: t('web_palette_group_recent'), options: recentOptions, best: 0 },
        { key: 'actions', title: t('web_palette_group_actions'), options: actions.map((a) => actionOption(a)), best: 0 },
        { key: 'navigation', title: t('web_palette_group_navigation'), options: navItems.map((i) => navOption(i)), best: 0 },
      ].filter((g) => g.options.length > 0) as Group[];
    }

    const lang = language();
    const ranked: Group[] = [];
    const rankedActions = rankItems(trimmed, actions.map((a) => ({ ...a, keywords: [...(a.keywords ?? []), a.subtitle ?? ''] })), 8, lang);
    ranked.push({
      key: 'actions',
      title: t('web_palette_group_actions'),
      options: rankedActions.map((r) => actionOption(r.item, r.match.ranges)),
      best: rankedActions[0]?.match.score ?? 0,
    });
    const rankedNav = rankItems(trimmed, navItems.map((i) => ({ ...i, title: i.label, keywords: [i.group ?? ''] })), 6, lang);
    ranked.push({
      key: 'navigation',
      title: t('web_palette_group_navigation'),
      options: rankedNav.map((r) => navOption(r.item, r.match.ranges)),
      best: rankedNav[0]?.match.score ?? 0,
    });
    for (const kind of ENTITY_KINDS) {
      const items = (entities?.items ?? []).filter((e) => e.kind === kind);
      const found = rankItems(trimmed, items, PER_ENTITY, lang);
      ranked.push({ key: kind, title: t(ENTITY_TITLE[kind]), options: found.map((r) => entityOption(r.item, r.match.ranges)), best: found[0]?.match.score ?? 0 });
    }
    const result: Group[] = orderGroups(ranked.map((g) => ({ ...g, items: g.options })));

    // Transactions last: they arrive later and should not push the instant results around.
    if (tx) {
      const page = tx.page;
      const options: Option[] = (page?.items ?? []).slice(0, TRANSACTIONS_SHOWN).map((group) => {
        const first = group.splits[0];
        const title = displayTitle(group);
        const subtitle = [formatDateShort(dateOf(first.date)), counterpartyText(first)].filter(Boolean).join(' · ');
        return {
          key: `tx:${group.id}`,
          title,
          ranges: matchItem(tx.query, title)?.ranges ?? [],
          subtitle,
          txType: first.type,
          money: { amount: totalAmount(group), currency: first.currency, type: first.type },
          recent: { key: `tx:${group.id}`, title, subtitle, icon: transactionTypeIcon(first.type), path: paths.transaction(group.id) },
          run: () => void navigate(paths.transaction(group.id)),
        };
      });
      if (page && page.total > 0) {
        const q = tx.query;
        options.push({
          key: `tx-all:${q}`,
          title: page.total > options.length ? t('web_palette_show_all_count', page.total) : t('web_palette_show_all'),
          ranges: [],
          subtitle: t('web_palette_show_all_supporting', q),
          icon: 'Search',
          recent: null,
          run: () => void navigate(transactionsSearchPath(q)),
        });
      }
      let note: ReactNode = null;
      if (tx.status === 'loading') note = <PaletteNote spinner>{t('web_palette_searching')}</PaletteNote>;
      else if (tx.status === 'error') note = <PaletteNote error>{t('web_palette_search_failed', errorMessage(tx.error))}</PaletteNote>;
      if (options.length > 0 || note) result.push({ key: 'transactions', title: t('common_transactions'), options, best: 0, note });
    }
    return result;
  }, [trimmed, actions, pages, entities, tx, recent, navigate]);

  // The flat option list (aria-activedescendant moves over it) and where each group starts (Tab).
  const flat = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const groupStarts = useMemo(() => {
    const starts: number[] = [];
    let at = 0;
    for (const g of groups) {
      if (g.options.length > 0) starts.push(at);
      at += g.options.length;
    }
    return starts;
  }, [groups]);
  const found = flat.findIndex((o) => o.key === activeKey);
  const activeIndex = found >= 0 ? found : flat.length > 0 ? 0 : -1;
  const active = activeIndex >= 0 ? flat[activeIndex] : null;
  const optionId = (index: number) => `${listId}-opt-${index}`;

  useEffect(() => {
    if (activeIndex < 0) return;
    document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex]);

  const moveTo = (index: number) => {
    if (index >= 0 && index < flat.length) setActiveKey(flat[index].key);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (flat.length === 0) return;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      moveTo((activeIndex + delta + flat.length) % flat.length);
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (active) run(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeOverlay();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      moveTo(groupJump(groupStarts, activeIndex, e.shiftKey));
    } else if (mod && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')) {
      e.preventDefault();
      closeOverlay();
    } else if ((e.key === 'PageDown' || e.key === 'PageUp') && flat.length > 0) {
      e.preventDefault();
      moveTo(Math.min(flat.length - 1, Math.max(0, activeIndex + (e.key === 'PageDown' ? 5 : -5))));
    }
  };

  const loading = !!trimmed && entities === null;
  const nothing = !!trimmed && flat.length === 0 && !loading && tx?.status !== 'loading' && !groups.some((g) => g.note);
  let index = 0;

  return createPortal(
    <div className="lp-scrim pal-scrim" onMouseDown={(e) => e.target === e.currentTarget && closeOverlay()}>
      <div className="pal" role="dialog" aria-modal="true" aria-label={t('web_palette_title')}>
        <div className="pal-head">
          <Icon icon="Search" />
          <input
            ref={inputRef}
            className="pal-input"
            type="text"
            role="combobox"
            aria-expanded={flat.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-label={t('web_palette_title')}
            placeholder={t('web_palette_placeholder')}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveKey(null);
            }}
            onKeyDown={onKeyDown}
          />
          <IconButton icon="Close" label={t('common_close')} tabIndex={-1} onClick={closeOverlay} />
        </div>
        <div className="pal-body">
          {entities && entities.failed.length > 0 && trimmed ? <PaletteNote error>{t('web_palette_load_failed')}</PaletteNote> : null}
          {loading ? <PaletteNote spinner>{t('web_palette_loading')}</PaletteNote> : null}
          <div id={listId} role="listbox" aria-label={t('web_palette_results')} className="pal-list">
            {groups.map((group) => {
              if (group.options.length === 0) return null;
              const headId = `${listId}-g-${group.key}`;
              return (
                <div key={group.key} role="group" aria-labelledby={headId} className="pal-group">
                  <div id={headId} className="pal-group-title" role="presentation">
                    {group.title}
                  </div>
                  {group.options.map((option) => {
                    const i = index++;
                    return (
                      <PaletteOptionRow
                        key={option.key}
                        id={optionId(i)}
                        option={option}
                        selected={i === activeIndex}
                        onHover={() => setActiveKey(option.key)}
                        onRun={() => run(option)}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
          {/* Outside the listbox: only options belong in it. */}
          {groups.map((group) => (group.note ? <div key={group.key}>{group.note}</div> : null))}
          {nothing ? (
            <div className="pal-empty">
              <Icon icon="SearchOff" size={32} />
              <div className="title-small">{t('web_palette_no_results')}</div>
              <div className="body-small on-surface-variant">{searchesTransactions(trimmed) ? t('web_palette_no_results_text') : t('web_palette_type_more')}</div>
            </div>
          ) : null}
          <div className="sr-only" aria-live="polite">
            {trimmed && !loading ? t('web_palette_result_count', flat.length) : ''}
          </div>
        </div>
        <div className="pal-foot" aria-hidden>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {t('web_palette_hint_move')}
          </span>
          <span>
            <kbd>Enter</kbd> {t('web_palette_hint_open')}
          </span>
          <span>
            <kbd>Tab</kbd> {t('web_palette_hint_groups')}
          </span>
          <span>
            <kbd>Esc</kbd> {t('web_palette_hint_close')}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PaletteOptionRow({ id, option, selected, onHover, onRun }: { id: string; option: Option; selected: boolean; onHover: () => void; onRun: () => void }) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      className={`pal-option${selected ? ' active' : ''}`}
      onMouseMove={() => !selected && onHover()}
      // Keep the focus in the field.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onRun}
    >
      {option.txType ? (
        // The type is read after the title (the option's name starts with what was found).
        <span aria-hidden style={{ display: 'contents' }}>
          <TransactionTypeIcon type={option.txType} size={32} />
        </span>
      ) : (
        <span className="pal-option-icon" aria-hidden>
          <Icon icon={option.icon ?? 'Search'} size={20} />
        </span>
      )}
      <span className="pal-option-text">
        <span className="pal-option-title">
          {highlightParts(option.title, option.ranges).map((part, i) => (part.mark ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}
        </span>
        {option.subtitle ? <span className="pal-option-subtitle">{option.subtitle}</span> : null}
        {option.txType ? <span className="sr-only">{transactionTypeLabel(option.txType)}</span> : null}
      </span>
      {option.money ? (
        <MoneyText amount={option.money.amount} currency={option.money.currency} type={option.money.type} className="amount-small pal-option-money" />
      ) : null}
      {option.shortcut ? <ShortcutKeys spec={option.shortcut} className="pal-option-keys" /> : null}
    </div>
  );
}

function PaletteNote({ children, spinner, error }: { children: ReactNode; spinner?: boolean; error?: boolean }) {
  return (
    <div className={`pal-note${error ? ' error' : ''}`} role={error ? 'alert' : undefined}>
      {spinner ? <span className="lp-spinner small" aria-hidden /> : <Icon icon={error ? 'ErrorOutline' : 'Info'} size={18} />}
      <span>{children}</span>
    </div>
  );
}
