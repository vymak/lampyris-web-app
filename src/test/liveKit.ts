/*
 * Shared fixture of the live tests (src/test/live/*.live.test.ts): the remote data source of the TEST user, a cleanup
 * stack that runs in afterAll (also when a test failed) and helpers that create named test data and register its
 * removal. Everything created here carries TEST_MARK; account deletions check the name first, so nothing the user
 * created can be deleted by mistake.
 */
import { afterAll, beforeAll, expect } from 'vitest';
import type { ApiClient } from '@/data/api/http';
import { isFireflyError } from '@/domain/errors';
import type { Account, AccountRole, TransactionDraft, TransactionGroup } from '@/domain/models';
import type { DataSource } from '@/domain/repository';
import { nowDateTime } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { TEST_MARK } from './leftovers';
import { liveSource, testName } from './live';

/** LIFO stack of removals; a 404 counts as already removed, other failures are reported after all ran. */
export class Cleanup {
  private readonly tasks: { what: string; run: () => Promise<unknown> }[] = [];

  later(what: string, run: () => Promise<unknown>): void {
    this.tasks.push({ what, run });
  }

  async run(): Promise<void> {
    const failures: string[] = [];
    while (this.tasks.length > 0) {
      const task = this.tasks.pop()!;
      try {
        await task.run();
      } catch (e) {
        if (isFireflyError(e) && e.kind === 'notFound') continue;
        failures.push(`${task.what}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (failures.length > 0) throw new Error(`Cleanup failed:\n${failures.join('\n')}`);
  }
}

export class Kit {
  readonly cleanup = new Cleanup();
  readonly f: DataSource['firefly'];
  readonly m: DataSource['management'];
  readonly x: DataSource['extras'];
  readonly att: DataSource['attachments'];

  constructor(
    readonly source: DataSource,
    readonly client: ApiClient,
  ) {
    this.f = source.firefly;
    this.m = source.management;
    this.x = source.extras;
    this.att = source.attachments;
  }

  name = testName;
  now = nowDateTime;

  later(what: string, run: () => Promise<unknown>): void {
    this.cleanup.later(what, run);
  }

  /** Deletes an account only when its name carries TEST_MARK (never one of the user's own accounts). */
  async deleteOwnAccount(id: string): Promise<void> {
    const account = await this.f.account(id);
    if (!account.name.includes(TEST_MARK)) throw new Error(`Refusing to delete account ${id} "${account.name}": not test data`);
    await this.m.deleteAccount(id);
  }

  laterAccount(id: string | null | undefined): void {
    if (id) this.later(`account ${id}`, () => this.deleteOwnAccount(id));
  }

  async asset(what: string, opening = '10000', role: AccountRole = 'defaultAsset', openingDate?: string): Promise<Account> {
    const account = await this.m.createAccount({
      name: testName(what),
      type: 'ASSET',
      role,
      currencyCode: 'CZK',
      openingBalance: new Big(opening),
      openingBalanceDate: openingDate ?? daysAgo(40),
      ...(role === 'ccAsset' ? { monthlyPaymentDate: daysAgo(0) } : {}),
    });
    this.laterAccount(account.id);
    return account;
  }

  async expense(what: string): Promise<Account> {
    const account = await this.m.createAccount({ name: testName(what), type: 'EXPENSE' });
    this.laterAccount(account.id);
    return account;
  }

  async revenue(what: string): Promise<Account> {
    const account = await this.m.createAccount({ name: testName(what), type: 'REVENUE' });
    this.laterAccount(account.id);
    return account;
  }

  /**
   * Creates a transaction and registers the removal of it and of everything the server created from names in it:
   * expense/revenue accounts given by name, categories and tags.
   */
  async create(draft: TransactionDraft): Promise<TransactionGroup> {
    const group = await this.f.createTransaction(draft);
    this.registerCreated(group, draft);
    return group;
  }

  registerCreated(group: TransactionGroup, draft?: TransactionDraft): void {
    this.later(`transaction ${group.id}`, () => this.f.deleteTransaction(group.id));
    for (const split of group.splits) {
      if (split.sourceName?.includes(TEST_MARK) && split.sourceType !== 'Asset account') this.laterAccount(split.sourceId);
      if (split.destinationName?.includes(TEST_MARK) && split.destinationType !== 'Asset account') this.laterAccount(split.destinationId);
      if (split.categoryId && split.categoryName?.includes(TEST_MARK)) {
        const id = split.categoryId;
        this.later(`category ${id}`, () => this.m.deleteCategory(id));
      }
    }
    const tags = new Set((draft?.splits ?? []).flatMap((s) => s.tags ?? []).filter((t) => t.includes(TEST_MARK)));
    if (tags.size > 0) {
      this.later(`tags ${[...tags].join(', ')}`, async () => {
        for (const tag of await this.f.tags()) if (tags.has(tag.name)) await this.m.deleteTag(tag.id);
      });
    }
  }

  /** A withdrawal from [source] to a new expense account named [shop] (or to an account id). */
  withdrawal(source: Account, amount: string, description: string, extra: Partial<TransactionDraft['splits'][number]> = {}, applyRules = true) {
    return this.create({
      type: 'WITHDRAWAL',
      applyRules,
      splits: [{ date: nowDateTime(), amount: new Big(amount), description, sourceId: source.id, destinationName: testName('Shop'), ...extra }],
    });
  }
}

/** The live kit of one test file: created in beforeAll (after the safety checks), cleaned up in afterAll. */
export function liveKit(): () => Kit {
  let kit: Kit | null = null;
  beforeAll(async () => {
    const { source, client } = await liveSource();
    kit = new Kit(source, client);
  });
  afterAll(async () => {
    if (kit) await kit.cleanup.run();
  });
  return () => {
    if (!kit) throw new Error('live kit not ready');
    return kit;
  };
}

export function daysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Compares amounts by value ("300" equals "300.00"). */
export function expectAmount(actual: Big | null | undefined, expected: string, message?: string): void {
  expect(actual, message).not.toBeNull();
  expect(actual, message).not.toBeUndefined();
  expect(actual!.toFixed(), message).toBe(new Big(expected).toFixed());
}

/** Expects [block] to fail with a FireflyError of [kind]; returns it. */
export async function expectFireflyError(block: () => Promise<unknown>, kind: string) {
  let error: unknown = null;
  try {
    await block();
  } catch (e) {
    error = e;
  }
  expect(isFireflyError(error), `expected a FireflyError "${kind}", got ${String(error)}`).toBe(true);
  expect((error as { kind: string }).kind).toBe(kind);
  return error as import('@/domain/errors').FireflyError;
}
