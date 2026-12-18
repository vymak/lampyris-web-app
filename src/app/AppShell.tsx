/*
 * The shell around the screens: a bottom navigation bar on phones and a navigation rail on tablets (Android:
 * ui/shell/AppShell.kt). Detail screens render inside it too, with the destination they belong to highlighted.
 *
 * Desktop (≥ 1100 px, web only): a labelled navigation drawer with every section of the More page and a "new
 * transaction" button replaces the rail. The transaction editor opened from outside the transaction list
 * (dashboard, an account, templates …) slides in as a side sheet over the screen it came from, which stays visible
 * behind it; from the list it opens in the list's detail pane (MasterDetail).
 *
 * The router matches every URL to this shell (path "*"); the screens are rendered here with useRoutes, so the
 * screen behind the sheet can keep its own (previous) location while the URL is the editor's.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useRoutes, type Location, type RouteObject } from 'react-router';
import { Icon, type IconName } from '@/ui/Icon';
import { ScreenFrameProvider, type ScreenFrame } from '@/ui/components/Screen';
import { useIsDesktop } from '@/ui/useMediaQuery';
import { t } from '@/i18n/i18n';
import { useAiReady } from './ai';
import { OfflineBanner } from '@/pwa/PwaUi';
import { paths } from './paths';
// Quick search (Ctrl+K) and keyboard shortcuts (src/screens/palette).
import { CommandLayer } from '@/screens/palette/CommandLayer';
import { DrawerSearchButton } from '@/screens/palette/SearchButtons';
// The AI chat as a side panel beside every page (desktop, src/screens/chat).
import { ChatPanel } from '@/screens/chat/ChatPanel';
import { toggleChatPanel, useChatPanelOpen } from '@/screens/chat/chatPanelStore';

interface Destination {
  path: string;
  label: string;
  icon: IconName;
  selectedIcon: IconName;
  /** Path prefixes that belong to this destination. */
  prefixes: string[];
}

function destinations(): Destination[] {
  return [
    { path: paths.dashboard(), label: t('shell_nav_dashboard'), icon: 'Outlined.Dashboard', selectedIcon: 'Dashboard', prefixes: ['/insights', '/monthly', '/cash-flow', '/spending-calendar', '/chat'] },
    { path: paths.transactions(), label: t('common_transactions'), icon: 'Outlined.ReceiptLong', selectedIcon: 'ReceiptLong', prefixes: ['/transactions'] },
    { path: paths.accounts(), label: t('common_accounts'), icon: 'Outlined.AccountBalanceWallet', selectedIcon: 'AccountBalanceWallet', prefixes: ['/accounts'] },
    { path: paths.budgets(), label: t('common_budgets'), icon: 'Outlined.PieChart', selectedIcon: 'PieChart', prefixes: ['/budgets', '/budget-plan'] },
    {
      path: paths.more(),
      label: t('common_more'),
      icon: 'Outlined.MoreHoriz',
      selectedIcon: 'MoreHoriz',
      prefixes: ['/more', '/categories', '/piggy-banks', '/subscriptions', '/tags', '/groups', '/rules', '/recurrences', '/templates', '/import', '/receipts', '/export', '/settings', '/about'],
    },
  ];
}

function isSelected(d: Destination, pathname: string): boolean {
  if (d.path === '/') return pathname === '/' || d.prefixes.some((p) => pathname.startsWith(p));
  return pathname === d.path || d.prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));
}

// ------------------------------------------------------------------------------------------- Desktop drawer

interface DrawerItem {
  key: string;
  path: string;
  label: string;
  icon: IconName;
  selectedIcon?: IconName;
  /** The section's root path; sub-pages (/accounts/7, /rules/new …) highlight it too. Dashboard: exact. */
  root: string;
}

interface DrawerGroup {
  key: string;
  title: string | null;
  items: DrawerItem[];
}

/** The drawer: the four top-level destinations, then the More page's sections in its order (MoreScreen.tsx). */
function drawerGroups(aiReady: boolean): DrawerGroup[] {
  const item = (key: string, path: string, label: string, icon: IconName, selectedIcon?: IconName): DrawerItem => ({
    key,
    path,
    label,
    icon,
    selectedIcon,
    root: path.split('?')[0],
  });
  return [
    {
      key: 'main',
      title: null,
      items: [
        item('dashboard', paths.dashboard(), t('shell_nav_dashboard'), 'Outlined.Dashboard', 'Dashboard'),
        item('transactions', paths.transactions(), t('common_transactions'), 'Outlined.ReceiptLong', 'ReceiptLong'),
        item('accounts', paths.accounts(), t('common_accounts'), 'Outlined.AccountBalanceWallet', 'AccountBalanceWallet'),
        item('budgets', paths.budgets(), t('common_budgets'), 'Outlined.PieChart', 'PieChart'),
      ],
    },
    {
      key: 'classification',
      title: t('more_section_classification'),
      items: [
        ...(aiReady ? [item('chat', paths.chat(), t('chat_title'), 'AutoAwesome')] : []),
        item('insights', paths.insights(), t('more_insights'), 'QueryStats'),
        item('monthly', paths.monthly(), t('web_months_title'), 'BarChart'),
        item('cash_flow', paths.cashFlow(), t('common_cash_flow'), 'Waves'),
        item('spending_calendar', paths.spendingCalendar(), t('spending_calendar_title'), 'CalendarMonth'),
        item('categories', paths.categories(), t('common_categories'), 'Category'),
        item('tags', paths.tags(), t('common_tags'), 'Sell'),
        item('groups', paths.objectGroups(), t('more_object_groups'), 'Workspaces'),
      ],
    },
    {
      key: 'planning',
      title: t('more_section_planning'),
      items: [
        item('budget_plan', paths.budgetPlan(), t('web_plan_title'), 'EditCalendar'),
        item('piggy', paths.piggyBanks(), t('common_piggy_banks'), 'Savings'),
        item('subscriptions', paths.subscriptions(), t('more_subscriptions'), 'EventRepeat'),
        item('templates', paths.templates(), t('templates_title'), 'Bookmarks'),
        item('recurrences', paths.recurrences(), t('more_recurrences'), 'Autorenew'),
        item('rules', paths.rules(), t('more_rules'), 'AutoFixHigh'),
      ],
    },
    {
      key: 'app',
      title: t('more_section_app'),
      items: [
        item('import', paths.import(), t('web_import_more_title'), 'UploadFile'),
        item('receipts', paths.receipts(), t('web_receipts_more_title'), 'ReceiptLong'),
        item('export', paths.export(), t('web_more_export'), 'FileDownload'),
        item('settings', paths.settings(), t('common_settings'), 'Settings'),
        item('about', paths.about(), t('more_about'), 'Info'),
      ],
    },
  ];
}

function drawerItemSelected(item: DrawerItem, pathname: string): boolean {
  if (item.root === '/') return pathname === '/';
  return pathname === item.root || pathname.startsWith(`${item.root}/`);
}

/** The pages the drawer links to: on desktop they need no back arrow. */
function isDrawerRoot(pathname: string): boolean {
  return drawerGroups(true).some((g) => g.items.some((i) => i.root === pathname));
}

function Drawer({ pathname }: { pathname: string }) {
  const aiReady = useAiReady();
  const groups = drawerGroups(aiReady);
  return (
    <nav className="lp-drawer" aria-label="Lampyris">
      <div className="lp-drawer-head">
        <img className="lp-drawer-logo" src="/icon-192.png" alt="Lampyris" />
        <span className="lp-drawer-brand" aria-hidden>
          {t('app_name')}
        </span>
      </div>
      <DrawerSearchButton />
      <Link to={paths.newTransaction()} className="lp-drawer-new">
        <Icon icon="Add" />
        {t('tx_add')}
      </Link>
      <div className="lp-drawer-items">
        {groups.map((group) => (
          <div key={group.key} className="lp-drawer-group" role={group.title ? 'group' : undefined} aria-labelledby={group.title ? `lp-drawer-${group.key}` : undefined}>
            {group.title ? (
              <div className="lp-drawer-section" id={`lp-drawer-${group.key}`}>
                {group.title}
              </div>
            ) : null}
            {group.items.map((item) => {
              if (item.key === 'chat') return <DrawerChatToggle key={item.key} item={item} />;
              const selected = drawerItemSelected(item, pathname);
              return (
                <Link key={item.key} to={item.path} className="lp-drawer-item" aria-current={selected ? 'page' : undefined}>
                  <Icon icon={selected && item.selectedIcon ? item.selectedIcon : item.icon} />
                  <span className="ellipsis">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

/** "Chat s AI" in the drawer opens and closes the side panel instead of leaving the page. */
function DrawerChatToggle({ item }: { item: DrawerItem }) {
  const open = useChatPanelOpen();
  return (
    <button type="button" className="lp-drawer-item" aria-pressed={open} title={t('web_chat_panel_open')} onClick={toggleChatPanel}>
      <Icon icon={item.icon} />
      <span className="ellipsis">{item.label}</span>
    </button>
  );
}

// ------------------------------------------------------------------------------------------- Editor side sheet

const TRANSACTION_EDITOR = /^\/transactions\/(new|[^/]+\/edit)\/?$/;

export function isTransactionEditorPath(pathname: string): boolean {
  return TRANSACTION_EDITOR.test(pathname);
}

/** A location of the transaction list or one of its details: the editor opens in the list's pane there. */
function isTransactionsSection(pathname: string): boolean {
  return pathname === '/transactions' || pathname.startsWith('/transactions/');
}

export interface AppShellProps {
  /** Every screen's route (absolute paths). */
  routes: RouteObject[];
  /** The transaction editor's routes, rendered into the side sheet. */
  sheetRoutes: RouteObject[];
}

export function AppShell({ routes, sheetRoutes }: AppShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const desktop = useIsDesktop();

  // The last screen that was not the transaction editor: the editor opened from it slides in over it (desktop).
  const lastScreen = useRef<Location | null>(null);
  const editorOpen = isTransactionEditorPath(location.pathname);
  const background = desktop && editorOpen && lastScreen.current && !isTransactionsSection(lastScreen.current.pathname) ? lastScreen.current : null;
  if (!editorOpen) lastScreen.current = location;
  const mainLocation = background ?? location;

  // Always with an explicit location, so the tree keeps its shape (and the screen its state) when the sheet opens.
  const main = useRoutes(routes, mainLocation);
  const sheet = useRoutes(sheetRoutes, location);

  const pathname = mainLocation.pathname;
  const items = destinations();
  // The bottom bar shows only on the top-level screens, as on Android; details and editors are full screen on a
  // phone. From tablet width up the rail stays on every screen.
  const topLevel = items.some((d) => d.path === location.pathname);
  useEffect(() => {
    document.body.classList.toggle('lp-no-nav', !topLevel);
  }, [topLevel]);

  const pageFrame = useMemo<ScreenFrame>(() => ({ kind: 'page', scroller: null, hideBack: desktop && isDrawerRoot(pathname) }), [desktop, pathname]);
  const [sheetEl, setSheetEl] = useState<HTMLDivElement | null>(null);
  const sheetFrame = useMemo<ScreenFrame>(() => ({ kind: 'sheet', scroller: sheetEl }), [sheetEl]);
  const sheetOpen = background != null;
  // The chat panel: desktop only, with the AI set up, not beside the chat's own page.
  const aiReady = useAiReady();
  const chatWanted = useChatPanelOpen();
  const chatOpen = desktop && aiReady && chatWanted && pathname !== paths.chat();

  useEffect(() => {
    if (!sheetOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [sheetOpen]);

  return (
    <div className={`lp-shell${topLevel ? '' : ' no-nav'}${chatOpen ? ' chat-open' : ''}`}>
      <nav className="lp-rail" aria-label="Lampyris" inert={sheetOpen || undefined}>
        <img className="lp-rail-logo" src="/icon-192.png" alt="Lampyris" />
        {items.map((d) => {
          const selected = isSelected(d, pathname);
          return (
            <Link key={d.path} to={d.path} className="lp-rail-item" aria-current={selected ? 'page' : undefined}>
              <span className="lp-rail-indicator">
                <Icon icon={selected ? d.selectedIcon : d.icon} />
              </span>
              {d.label}
            </Link>
          );
        })}
      </nav>
      {desktop ? (
        <div className="lp-drawer-host" inert={sheetOpen || undefined} aria-hidden={sheetOpen || undefined}>
          <Drawer pathname={pathname} />
        </div>
      ) : null}
      <div className="lp-shell-main" inert={sheetOpen || undefined} aria-hidden={sheetOpen || undefined}>
        {/* PWA (src/pwa): "You are offline" above the screens. */}
        <OfflineBanner />
        <ScreenFrameProvider value={pageFrame}>{main}</ScreenFrameProvider>
      </div>
      <nav className="lp-navbar" aria-label="Lampyris" hidden={!topLevel}>
        {items.map((d) => {
          const selected = isSelected(d, location.pathname);
          return (
            <Link key={d.path} to={d.path} className="lp-navbar-item" aria-current={selected ? 'page' : undefined}>
              <span className="lp-navbar-indicator">
                <Icon icon={selected ? d.selectedIcon : d.icon} />
              </span>
              <span className="ellipsis" style={{ maxWidth: '100%' }}>{d.label}</span>
            </Link>
          );
        })}
      </nav>
      {chatOpen ? (
        <div className="lp-chat-panel-host" inert={sheetOpen || undefined} aria-hidden={sheetOpen || undefined}>
          <ChatPanel />
        </div>
      ) : null}
      {sheetOpen ? (
        <div
          className="lp-side-sheet-scrim"
          onMouseDown={(e) => {
            // Like the editor's X: back to the screen behind (the editor asks about unsaved changes).
            if (e.target === e.currentTarget) void navigate(-1);
          }}
        >
          <div className="lp-side-sheet" ref={setSheetEl} role="dialog" aria-modal="true" aria-label={t('web_layout_editor_panel')}>
            <ScreenFrameProvider value={sheetFrame}>{sheet}</ScreenFrameProvider>
          </div>
        </div>
      ) : null}
      {/* Ctrl+K and the other shortcuts; the palette's pages are the side menu's (src/screens/palette). */}
      <CommandLayer pages={drawerGroups} />
    </div>
  );
}
