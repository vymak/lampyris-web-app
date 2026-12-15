/*
 * Direct REST access to the Firefly III TEST user for the live specs (*.live.spec.ts): setup of fixture data,
 * checks of what the UI stored, and cleanup. Same safety rules as src/test/live.ts: refuses the instance owner and
 * users with more than 200 transactions; deletes only objects whose name carries TEST_MARK. Never prints the token.
 */
import { expect } from '@playwright/test';
import { findLeftovers, TEST_MARK } from '../src/test/leftovers';
import { liveEnv } from './helpers';

export { TEST_MARK };

type Json = Record<string, unknown>;
export type Item = { id: string; attributes: Json };

let counter = 0;
/** A name marking test data, unique within the run. */
export const testName = (what: string) => `${TEST_MARK} ${what} ${Date.now().toString(36)}${(counter++).toString(36)}`;

export class LiveApi {
  private readonly url: string;
  private readonly token: string;
  private readonly cleanups: { what: string; run: () => Promise<unknown> }[] = [];

  constructor() {
    const env = liveEnv();
    this.url = env.url.replace(/\/+$/, '');
    this.token = env.token;
  }

  async request(method: string, path: string, body?: unknown): Promise<{ status: number; json: Json | null }> {
    const response = await fetch(`${this.url}/api/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, json: text.trim() ? (JSON.parse(text) as Json) : null };
  }

  async get(path: string): Promise<Item> {
    const r = await this.request('GET', path);
    if (r.status !== 200) throw new Error(`GET ${path}: HTTP ${r.status}`);
    return r.json!.data as Item;
  }

  async list(path: string): Promise<Item[]> {
    const items: Item[] = [];
    for (let page = 1; page < 50; page++) {
      const r = await this.request('GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=100`);
      if (r.status !== 200) throw new Error(`GET ${path}: HTTP ${r.status}`);
      items.push(...(r.json!.data as Item[]));
      const meta = r.json!.meta as { pagination?: { total_pages?: number } } | undefined;
      if (page >= (meta?.pagination?.total_pages ?? 1)) break;
    }
    return items;
  }

  async create(path: string, body: Json): Promise<Item> {
    const r = await this.request('POST', path, body);
    if (r.status !== 200) throw new Error(`POST ${path}: HTTP ${r.status} ${JSON.stringify(r.json)}`);
    return r.json!.data as Item;
  }

  /** Safety checks of src/test/live.ts. */
  async guard(): Promise<void> {
    const user = await this.get('about/user');
    if (user.attributes.role === 'owner' && process.env.FIREFLY_TEST_ALLOW_OWNER !== 'yes') throw new Error('Refusing to run live tests as the instance owner');
    const r = await this.request('GET', 'transactions?limit=1');
    const total = (r.json!.meta as { pagination: { total: number } }).pagination.total;
    if (total > 200 && process.env.FIREFLY_TEST_ALLOW_OWNER !== 'yes') throw new Error('Refusing to run live tests on an account with more than 200 transactions');
  }

  /** Registers a DELETE of [path] (only when the object carries TEST_MARK, checked right before deleting). */
  later(path: string): void {
    this.cleanups.push({
      what: path,
      run: async () => {
        const r = await this.request('GET', path);
        if (r.status === 404) return;
        const a = ((r.json?.data as Item | undefined)?.attributes ?? {}) as Json;
        const label = [a.name, a.title, a.tag, a.description, a.group_title, ...(((a.transactions as Json[]) ?? []).map((t) => t.description))];
        if (!label.some((v) => typeof v === 'string' && v.includes(TEST_MARK))) throw new Error(`Refusing to delete ${path}: not test data`);
        const d = await this.request('DELETE', path);
        if (d.status !== 204 && d.status !== 404) throw new Error(`DELETE ${path}: HTTP ${d.status}`);
      },
    });
  }

  /** Runs the registered deletions (LIFO), then deletes whatever else carries [mark] (made through the UI). */
  async cleanup(mark: string): Promise<void> {
    const failures: string[] = [];
    while (this.cleanups.length > 0) {
      const task = this.cleanups.pop()!;
      await task.run().catch((e: Error) => failures.push(`${task.what}: ${e.message}`));
    }
    const del = async (path: string) => {
      const r = await this.request('DELETE', path);
      if (r.status !== 204 && r.status !== 404) failures.push(`DELETE ${path}: HTTP ${r.status}`);
    };
    const has = (...values: unknown[]) => values.some((v) => typeof v === 'string' && v.includes(mark));
    for (const t of await this.list('transactions?type=all')) {
      if (has(t.attributes.group_title, ...((t.attributes.transactions as Json[]) ?? []).map((s) => s.description))) await del(`transactions/${t.id}`);
    }
    for (const [path, field] of [
      ['recurrences', 'title'],
      ['rules', 'title'],
      ['rule-groups', 'title'],
      ['piggy-banks', 'name'],
      ['subscriptions', 'name'],
      ['budgets', 'name'],
      ['categories', 'name'],
      ['tags', 'tag'],
    ] as const) {
      for (const item of await this.list(path)) if (has(item.attributes[field])) await del(`${path}/${item.id}`);
    }
    for (const a of await this.list('accounts?type=all')) if (has(a.attributes.name)) await del(`accounts/${a.id}`);
    // Object groups LAST: deleting a group the server does not detach accounts, categories and subscriptions from
    // leaves orphan links, and every account list then fails with HTTP 500 ("Undefined array key").
    for (const g of await this.list('object-groups')) if (has(g.attributes.title)) await del(`object-groups/${g.id}`);
    expect(failures, failures.join('\n')).toEqual([]);
  }

  /** Runs [block], then always [cleanup] of [mark]; a failure of the block is reported first (not hidden by cleanup). */
  async run(mark: string, block: () => Promise<void>): Promise<void> {
    let failure: unknown = null;
    try {
      await block();
    } catch (e) {
      failure = e;
    }
    try {
      await this.cleanup(mark);
    } catch (e) {
      if (failure) console.error(`Cleanup failed too: ${e instanceof Error ? e.message : String(e)}`);
      else failure = e;
    }
    if (failure) throw failure;
  }

  // ---- Fixture helpers ----

  async asset(what: string, opening = '1000', role = 'defaultAsset'): Promise<Item> {
    const today = new Date().toISOString().slice(0, 10);
    const account = await this.create('accounts', {
      name: testName(what),
      type: 'asset',
      account_role: role,
      currency_code: 'CZK',
      opening_balance: opening,
      opening_balance_date: today,
    });
    this.later(`accounts/${account.id}`);
    return account;
  }

  async balance(accountId: string): Promise<number> {
    return Number((await this.get(`accounts/${accountId}`)).attributes.current_balance);
  }

  /** Transactions (groups) whose description or title contains [text]. */
  async transactionsNamed(text: string): Promise<Item[]> {
    return (await this.list('transactions?type=all')).filter((t) =>
      [t.attributes.group_title, ...((t.attributes.transactions as Json[]) ?? []).map((s) => s.description)].some((v) => typeof v === 'string' && v.includes(text)),
    );
  }

  /** Nothing named TEST_MARK may be left on the test user. */
  async expectNoLeftovers(): Promise<void> {
    const left = await findLeftovers(this.url, this.token);
    expect(left, `left behind:\n${left.join('\n')}`).toEqual([]);
  }
}
