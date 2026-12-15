/*
 * The shell around the top-level screens: a bottom navigation bar on narrow screens and a navigation rail on wide
 * ones (Android: ui/shell/AppShell.kt). Detail screens render inside it too, with the destination they belong to
 * highlighted.
 */
import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { Icon, type IconName } from '@/ui/Icon';
import { t } from '@/i18n/i18n';
import { paths } from './paths';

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
    { path: paths.dashboard(), label: t('shell_nav_dashboard'), icon: 'Outlined.Dashboard', selectedIcon: 'Dashboard', prefixes: ['/insights', '/cash-flow', '/spending-calendar', '/chat'] },
    { path: paths.transactions(), label: t('common_transactions'), icon: 'Outlined.ReceiptLong', selectedIcon: 'ReceiptLong', prefixes: ['/transactions'] },
    { path: paths.accounts(), label: t('common_accounts'), icon: 'Outlined.AccountBalanceWallet', selectedIcon: 'AccountBalanceWallet', prefixes: ['/accounts'] },
    { path: paths.budgets(), label: t('common_budgets'), icon: 'Outlined.PieChart', selectedIcon: 'PieChart', prefixes: ['/budgets'] },
    {
      path: paths.more(),
      label: t('common_more'),
      icon: 'Outlined.MoreHoriz',
      selectedIcon: 'MoreHoriz',
      prefixes: ['/more', '/categories', '/piggy-banks', '/subscriptions', '/tags', '/groups', '/rules', '/recurrences', '/templates', '/export', '/settings', '/about'],
    },
  ];
}

function isSelected(d: Destination, pathname: string): boolean {
  if (d.path === '/') return pathname === '/' || d.prefixes.some((p) => pathname.startsWith(p));
  return pathname === d.path || d.prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(`${p}?`));
}

export function AppShell() {
  const { pathname } = useLocation();
  const items = destinations();
  // The bottom bar shows only on the top-level screens, as on Android; details and editors are full screen on a
  // phone. From tablet width up the rail stays on every screen.
  const topLevel = items.some((d) => d.path === pathname);
  useEffect(() => {
    document.body.classList.toggle('lp-no-nav', !topLevel);
  }, [topLevel]);
  return (
    <div className={`lp-shell${topLevel ? '' : ' no-nav'}`}>
      <nav className="lp-rail" aria-label="Lampyris">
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
      <div className="lp-shell-main">
        <Outlet />
      </div>
      <nav className="lp-navbar" aria-label="Lampyris" hidden={!topLevel}>
        {items.map((d) => {
          const selected = isSelected(d, pathname);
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
    </div>
  );
}
