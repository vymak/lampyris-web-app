/*
 * The data the command palette searches (web only), loaded through the repositories the screens use, so it works
 * the same against a server and in the demo:
 * - accounts (asset and liabilities, with balances), categories, budgets, tags, piggy banks, subscriptions, rules,
 *   recurrences, object groups and the expense and revenue accounts: loaded once when the palette first opens and kept
 *   for the session; any write in the app (changes) drops them;
 * - templates: kept in this browser (templateStore), read again every time, so a new or renamed one is found at once;
 * - transactions: the server's search (Firefly III search syntax works as typed), first page only, cached per query
 *   for the session (dropped by a write too). The palette debounces and ignores outdated answers.
 */
import type { DataSource } from '@/domain/repository';
import type { Money, Page, TransactionGroup } from '@/domain/models';
import { nextOccurrence } from '@/domain/models';
import { thisMonth } from '@/domain/period';
import { formatDate } from '@/format/date';
import { listTemplates, type TransactionTemplate } from '@/screens/templates/templateStore';
import { paths } from '@/app/paths';
import { t } from '@/i18n/i18n';
import type { IconName } from '@/ui/Icon';
import { accountIconOf, accountListTypeLabel, accountSubtitle, repeatFrequencyLabel, transactionTypeLabel } from '@/ui/components/labels';

export type EntityKind = 'account' | 'counterparty' | 'category' | 'budget' | 'tag' | 'piggy' | 'subscription' | 'recurrence' | 'template' | 'group' | 'rule';

/** The order of the data groups when they score the same. */
export const ENTITY_KINDS: EntityKind[] = ['account', 'category', 'budget', 'tag', 'piggy', 'subscription', 'recurrence', 'template', 'counterparty', 'group', 'rule'];

/** The kinds loaded from the data source (templates live in this browser and are read on every search). */
const LOADED_KINDS: EntityKind[] = ENTITY_KINDS.filter((k) => k !== 'template');

export interface PaletteEntity {
  kind: EntityKind;
  id: string;
  title: string;
  subtitle: string | null;
  /** Searched too, not highlighted (account numbers, groups). */
  keywords: string[];
  icon: IconName;
  path: string;
  /** Shown at the end of the row (respects Hide amounts). */
  money: Money | null;
  /** Inactive records rank lower. */
  boost: number;
}

export interface EntityLoad {
  items: PaletteEntity[];
  /** Kinds that could not be loaded (the rest still works). */
  failed: EntityKind[];
}

const entity = (e: Omit<PaletteEntity, 'keywords' | 'money' | 'boost' | 'subtitle'> & Partial<PaletteEntity>): PaletteEntity => ({
  subtitle: null,
  keywords: [],
  money: null,
  boost: 0,
  ...e,
});

const INACTIVE = -25;

async function loadKind(source: DataSource, kind: EntityKind): Promise<PaletteEntity[]> {
  switch (kind) {
    case 'account': {
      const [assets, liabilities] = await Promise.all([source.firefly.accounts('asset'), source.firefly.accounts('liabilities')]);
      return [...assets, ...liabilities].map((a) =>
        entity({
          kind,
          id: a.id,
          title: a.name,
          subtitle: a.active ? accountSubtitle(a) : `${accountSubtitle(a)} · ${t('web_palette_inactive')}`,
          keywords: [a.iban ?? '', a.accountNumber ?? '', a.groupTitle ?? ''].filter(Boolean),
          icon: accountIconOf(a),
          path: paths.account(a.id),
          money: { amount: a.balance, currency: a.currency },
          boost: a.active ? 0 : INACTIVE,
        }),
      );
    }
    case 'counterparty': {
      // Shops, payees and payers: found by name, opened like any account (their transactions); no balances shown.
      const [expense, revenue] = await Promise.all([source.firefly.accounts('expense'), source.firefly.accounts('revenue')]);
      return [...expense.map((a) => ({ a, list: 'expense' as const })), ...revenue.map((a) => ({ a, list: 'revenue' as const }))].map(({ a, list }) =>
        entity({
          kind,
          id: a.id,
          title: a.name,
          subtitle: a.active ? accountListTypeLabel(list) : `${accountListTypeLabel(list)} · ${t('web_palette_inactive')}`,
          keywords: [a.iban ?? '', a.accountNumber ?? ''].filter(Boolean),
          icon: accountIconOf(a),
          path: paths.account(a.id),
          boost: a.active ? 0 : INACTIVE,
        }),
      );
    }
    case 'category':
      return (await source.firefly.autocompleteCategories(''))
        .filter((c): c is { id: string; name: string } => !!c.id)
        .map((c) => entity({ kind, id: c.id, title: c.name, icon: 'Category', path: paths.category(c.id) }));
    case 'budget':
      return (await source.firefly.autocompleteBudgets(''))
        .filter((b): b is { id: string; name: string } => !!b.id)
        .map((b) => entity({ kind, id: b.id, title: b.name, icon: 'PieChart', path: paths.budget(b.id) }));
    case 'tag':
      return (await source.firefly.tags()).map((tag) =>
        entity({ kind, id: tag.id, title: tag.name, subtitle: tag.description || null, icon: 'Sell', path: paths.tag(tag.id) }),
      );
    case 'piggy':
      return (await source.firefly.piggyBanks()).map((p) =>
        entity({
          kind,
          id: p.id,
          title: p.name,
          subtitle: p.accounts.map((a) => a.accountName).join(', ') || null,
          keywords: [p.groupTitle ?? ''].filter(Boolean),
          icon: 'Savings',
          path: paths.piggyBank(p.id),
          money: { amount: p.currentAmount, currency: p.currency },
          boost: p.active ? 0 : INACTIVE,
        }),
      );
    case 'subscription': {
      const month = thisMonth();
      return (await source.firefly.subscriptions(month.start, month.end)).map((s) =>
        entity({
          kind,
          id: s.id,
          title: s.name,
          subtitle: s.active ? repeatFrequencyLabel(s.repeatFrequency) : `${repeatFrequencyLabel(s.repeatFrequency)} · ${t('web_palette_inactive')}`,
          keywords: [s.groupTitle ?? ''].filter(Boolean),
          icon: 'EventRepeat',
          path: paths.subscription(s.id),
          money: { amount: s.amountMax, currency: s.currency },
          boost: s.active ? 0 : INACTIVE,
        }),
      );
    }
    case 'recurrence':
      return (await source.management.recurrences()).map((r) => {
        const next = r.active ? nextOccurrence(r) : null;
        const parts = [transactionTypeLabel(r.type), next ? t('web_palette_next_on', formatDate(next)) : null, r.active ? null : t('web_palette_inactive')];
        return entity({
          kind,
          id: r.id,
          title: r.title,
          subtitle: parts.filter(Boolean).join(' · '),
          keywords: [r.description ?? ''].filter(Boolean),
          icon: 'Autorenew',
          path: paths.recurrence(r.id),
          boost: r.active ? 0 : INACTIVE,
        });
      });
    case 'group':
      return (await source.management.objectGroups()).map((g) => entity({ kind, id: g.id, title: g.title, icon: 'Workspaces', path: paths.objectGroup(g.id) }));
    case 'template':
      return templateEntities(listTemplates());
    case 'rule':
      return (await source.management.rules()).map((r) =>
        entity({
          kind,
          id: r.id,
          title: r.title,
          subtitle: r.active ? r.groupTitle : `${r.groupTitle ?? ''}${r.groupTitle ? ' · ' : ''}${t('web_palette_inactive')}`,
          keywords: [r.description ?? ''].filter(Boolean),
          icon: 'AutoFixHigh',
          path: paths.editRule(r.id),
          boost: r.active ? 0 : INACTIVE,
        }),
      );
  }
}

/** The templates as palette rows: picking one starts a new transaction filled from it. */
export function templateEntities(templates: TransactionTemplate[]): PaletteEntity[] {
  return templates.map((tpl) =>
    entity({
      kind: 'template',
      id: tpl.id,
      title: tpl.name,
      subtitle: [transactionTypeLabel(tpl.type), tpl.description].filter(Boolean).join(' · '),
      keywords: [tpl.categoryName ?? '', tpl.otherAccountName ?? ''].filter(Boolean),
      icon: 'Bookmarks',
      path: paths.newTransaction({ type: tpl.type, templateId: tpl.id }),
    }),
  );
}

/** The palette's session cache for one data source. */
export class PaletteCache {
  private entityLoad: Promise<EntityLoad> | null = null;
  private searches = new Map<string, Promise<Page<TransactionGroup>>>();

  constructor(private readonly source: DataSource) {
    source.changes.subscribe(() => {
      this.entityLoad = null;
      this.searches.clear();
    });
  }

  /** Every searchable record; loaded once (again after a write). A kind that fails is reported, not thrown. */
  /** The last answer of entities(): the same object while neither the records nor the templates changed. */
  private merged: { loaded: EntityLoad; templates: TransactionTemplate[]; result: EntityLoad } | null = null;

  entities(): Promise<EntityLoad> {
    return this.loadedEntities().then((loaded) => {
      let templates: TransactionTemplate[] = [];
      try {
        templates = listTemplates();
      } catch (e) {
        console.warn(e);
      }
      const m = this.merged;
      if (m && m.loaded === loaded && m.templates.length === templates.length && m.templates.every((x, i) => x === templates[i])) return m.result;
      const result = { ...loaded, items: [...loaded.items, ...templateEntities(templates)] };
      this.merged = { loaded, templates, result };
      return result;
    });
  }

  private loadedEntities(): Promise<EntityLoad> {
    if (!this.entityLoad) {
      const load = Promise.all(
        LOADED_KINDS.map((kind) =>
          loadKind(this.source, kind).then(
            (items) => ({ kind, items, ok: true }),
            (error: unknown) => {
              console.warn(error);
              return { kind, items: [] as PaletteEntity[], ok: false };
            },
          ),
        ),
      ).then((results) => ({ items: results.flatMap((r) => r.items), failed: results.filter((r) => !r.ok).map((r) => r.kind) }));
      this.entityLoad = load;
      // A complete failure (offline) is tried again next time.
      void load.then((r) => {
        if (r.failed.length === LOADED_KINDS.length && this.entityLoad === load) this.entityLoad = null;
      });
    }
    return this.entityLoad;
  }

  /** The first page of the server's transaction search for [query] (cached; a failed search is not). */
  searchTransactions(query: string): Promise<Page<TransactionGroup>> {
    const key = query.trim();
    let pending = this.searches.get(key);
    if (!pending) {
      pending = this.source.firefly.searchTransactions(key, 1);
      this.searches.set(key, pending);
      pending.catch(() => {
        if (this.searches.get(key) === pending) this.searches.delete(key);
      });
    }
    return pending;
  }
}

const caches = new WeakMap<DataSource, PaletteCache>();

export function paletteCache(source: DataSource): PaletteCache {
  let cache = caches.get(source);
  if (!cache) {
    cache = new PaletteCache(source);
    caches.set(source, cache);
  }
  return cache;
}

/** The transactions list showing every result of [query] ("Zobrazit všechny výsledky"). */
export function transactionsSearchPath(query: string): string {
  return `${paths.transactions()}?${new URLSearchParams({ q: query.trim() }).toString()}`;
}
