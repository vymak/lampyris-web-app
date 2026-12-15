/*
 * Finds data left behind by the live tests: everything whose name, title, description or notes contains TEST_MARK.
 * Dependency-free (plain fetch straight to the test server), so the vitest global teardown and the Playwright live
 * specs can both use it. Read-only. The token is never printed.
 */

/** Every object the live tests create carries this text (see testName in src/test/live.ts). */
export const TEST_MARK = 'Lampyris web test';

type Item = { id: string; attributes: Record<string, unknown> };

async function allPages(url: string, token: string, path: string, query = ''): Promise<Item[]> {
  const items: Item[] = [];
  for (let page = 1; page <= 100; page++) {
    const response = await fetch(`${url}/api/v1/${path}?page=${page}&limit=100${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`GET ${path} failed with HTTP ${response.status}`);
    const body = (await response.json()) as { data: Item[]; meta?: { pagination?: { total_pages?: number } } };
    items.push(...body.data);
    if (body.data.length === 0 || page >= (body.meta?.pagination?.total_pages ?? 1)) break;
  }
  return items;
}

const marked = (...values: unknown[]) => values.some((v) => typeof v === 'string' && v.includes(TEST_MARK));

/**
 * "kind id: name" of every leftover: accounts, transactions (descriptions, group titles, notes), budgets, categories,
 * tags, piggy banks, subscriptions, rules, rule groups, recurrences, attachments, transaction links, object groups.
 */
export async function findLeftovers(url: string, token: string): Promise<string[]> {
  const found: string[] = [];
  const check = async (kind: string, path: string, fields: (a: Record<string, unknown>) => unknown[], query = '') => {
    for (const item of await allPages(url, token, path, query)) {
      const values = fields(item.attributes);
      if (marked(...values)) found.push(`${kind} ${item.id}: ${values.find((v) => typeof v === 'string' && v.includes(TEST_MARK))}`);
    }
  };
  await check('account', 'accounts', (a) => [a.name, a.notes], '&type=all');
  await check(
    'transaction',
    'transactions',
    (a) => [a.group_title, ...((a.transactions as Record<string, unknown>[] | undefined) ?? []).flatMap((t) => [t.description, t.notes, ...((t.tags as string[]) ?? [])])],
    '&type=all',
  );
  await check('budget', 'budgets', (a) => [a.name, a.notes]);
  await check('category', 'categories', (a) => [a.name, a.notes]);
  await check('tag', 'tags', (a) => [a.tag, a.description]);
  await check('piggy bank', 'piggy-banks', (a) => [a.name, a.notes, a.object_group_title]);
  await check('subscription', 'subscriptions', (a) => [a.name, a.notes, a.object_group_title]);
  await check('rule', 'rules', (a) => [a.title, a.description]);
  await check('rule group', 'rule-groups', (a) => [a.title, a.description]);
  await check('recurrence', 'recurrences', (a) => [a.title, a.description, a.notes]);
  await check('attachment', 'attachments', (a) => [a.filename, a.title, a.notes]);
  await check('transaction link', 'transaction-links', (a) => [a.notes]);
  await check('object group', 'object-groups', (a) => [a.title]);
  return found;
}
