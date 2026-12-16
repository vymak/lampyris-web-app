/*
 * The whole import against the demo data: parse a ČSOB CSV of the demo checking account, plan, write, check the
 * balances, and a re-import that finds every row as a duplicate.
 */
process.env.TZ = 'Europe/Prague';

import { beforeEach, describe, expect, it } from 'vitest';
import { createDemoDataSourceWith } from '@/data/demo/dataSource';
import type { DataSource } from '@/domain/repository';
import { dateOf } from '@/lib/dates';
import { setLanguageForTests } from '@/i18n/i18n';
import { findAccountByNumber } from './accountNumbers';
import { FireflyError } from '@/domain/errors';
import type { TransactionDraft } from '@/domain/models';
import { importRows, loadImportContext, withOutcome, writeImport } from './importData';
import { planImport, rowsToImport } from './importPlan';
import { parseStatementFile } from './parseStatement';
import { csobCsv, encodeCp1250 } from './testStatements';

const TODAY = '2026-12-10';
const demo = (): DataSource => createDemoDataSourceWith({ today: () => TODAY, latencyMs: 0 });

beforeEach(() => setLanguageForTests('cs'));

describe('statement import (demo)', () => {
  it('plans, writes and finds everything again on a re-import', async () => {
    const ds = demo();
    const accounts = await ds.firefly.accounts('asset');
    const checking = accounts.find((a) => a.accountNumber === '2801234567/2010')!;
    const savings = accounts.find((a) => a.accountNumber === '2801234575/2010')!;
    // An existing withdrawal of the checking account, written again by the bank without an id.
    const existing = (await ds.firefly.accountTransactions(checking.id, 1, '2026-12-01', TODAY)).items.find(
      (g) => g.splits.length === 1 && g.splits[0].type === 'WITHDRAWAL' && g.splits[0].sourceId === checking.id,
    )!;
    const existingDate = dateOf(existing.splits[0].date);

    const csv = csobCsv({
      account: '2801234567/2010',
      rows: [
        { date: '2026-12-09', amount: '-127.30', id: 'T-1', operation: 'Platba kartou', place: 'Pekárna U Mlýna' },
        { date: '2026-12-09', amount: '-2537.00', counterpartyAccount: '2801234575/2010', counterpartyName: 'Spořicí účet', id: 'T-2', operation: 'Odchozí úhrada' },
        { date: '2026-12-10', amount: '1513.00', counterpartyAccount: '19-2000145399/0800', counterpartyName: 'Pan Novák', id: 'T-3', operation: 'Příchozí úhrada', message: 'Vrácení za lístky' },
        { date: existingDate, amount: `-${existing.splits[0].amount.toFixed(2)}`, id: '', operation: 'Platba kartou', message: existing.splits[0].description },
      ],
    });
    const { statement } = parseStatementFile(encodeCp1250(csv));
    expect(findAccountByNumber(statement.accountNumber, accounts)?.id).toBe(checking.id);

    const context = await loadImportContext(ds, checking, accounts, statement.start!, statement.end!);
    const plan = planImport(statement.rows, context);
    expect(plan.map((r) => [r.type, r.duplicate?.reason ?? null, r.selected])).toEqual([
      ['WITHDRAWAL', null, true],
      ['TRANSFER', null, true],
      ['DEPOSIT', null, true],
      ['WITHDRAWAL', 'amountDate', false],
    ]);
    expect(plan[3].duplicate?.group.id).toBe(existing.id);
    expect(plan[1].transferAccount?.id).toBe(savings.id);
    // The demo's rule "Pekárna" (destination account starts with) and the bakery's history.
    expect(plan[0].categoryName).not.toBe('');
    expect(plan[0].counterparty).toBe('Pekárna U Mlýna');

    const before = { checking: (await ds.firefly.account(checking.id)).balance, savings: (await ds.firefly.account(savings.id)).balance };
    const progress: number[] = [];
    const result = await writeImport(ds, rowsToImport(plan), checking, (n) => progress.push(n));
    expect(result.items.map((i) => i.status)).toEqual(['done', 'done', 'done']);
    expect(progress).toEqual([1, 2, 3]);
    const created = result.items[0].group!;
    expect(created.splits[0]).toMatchObject({ externalId: 'T-1', destinationName: 'Pekárna U Mlýna', categoryName: plan[0].categoryName });
    expect(created.splits[0].notes).toContain('Platba kartou');

    const after = { checking: (await ds.firefly.account(checking.id)).balance, savings: (await ds.firefly.account(savings.id)).balance };
    expect(before.checking.minus(after.checking).toFixed()).toBe('1151.3'); // -127.30 - 2537 + 1513
    expect(after.savings.minus(before.savings).toFixed()).toBe('2537');

    // Re-import: every row is found (the three new ones by their external id).
    const again = planImport(statement.rows, await loadImportContext(ds, checking, accounts, statement.start!, statement.end!));
    expect(again.map((r) => r.duplicate?.reason ?? null)).toEqual(['externalId', 'externalId', 'externalId', 'amountDate']);
    expect(rowsToImport(again)).toEqual([]);
  });

  it('looks for a write without an answer before it is tried again', async () => {
    const ds = demo();
    const accounts = await ds.firefly.accounts('asset');
    const account = accounts.find((a) => a.accountNumber === '2801234567/2010')!;
    const { statement } = parseStatementFile(encodeCp1250(csobCsv({ account: '2801234567/2010', rows: [{ date: '2026-12-09', amount: '-10.00', id: 'L-1' }, { date: '2026-12-09', amount: '-20.00', id: 'L-2' }] })));
    const context = await loadImportContext(ds, account, accounts, statement.start!, statement.end!);
    const target = { source: ds, account, ownAccounts: accounts, statement, known: new Set(context.existing.map((g) => g.id)) };
    const create = ds.firefly.createTransaction.bind(ds.firefly);
    const sent: TransactionDraft[] = [];
    let store = true;
    ds.firefly.createTransaction = async (draft) => {
      sent.push(draft);
      if (store) await create(draft);
      store = false;
      throw new FireflyError('network', 'timeout', 0);
    };

    // The first one was stored, the answer got lost; the second one is not there (yet).
    let rows = planImport(statement.rows, context);
    const first = await importRows(target, rows);
    rows = withOutcome(rows, first);
    expect(rows.map((r) => [r.duplicate?.reason ?? null, r.selected, !!r.uncertain])).toEqual([['imported', false, false], [null, false, true]]);
    expect([...first.uncertain]).toEqual(['1']);

    // The slow server stores it now: the second try finds it and writes nothing.
    await create(sent[1]);
    const again = await importRows(target, [rows[1]]);
    expect(again.items.map((i) => i.status)).toEqual(['done']);
    expect(sent).toHaveLength(2);

    // Not written either while the lookup fails.
    ds.firefly.accountTransactions = async () => Promise.reject(new FireflyError('network', 'offline', 0));
    const blocked = await importRows(target, [rows[1]]);
    expect([blocked.items[0].status, blocked.uncertain.has('1'), sent.length]).toEqual(['failed', true, 2]);
  });

  it('reports a failed row and goes on with the others', async () => {
    const ds = demo();
    const accounts = await ds.firefly.accounts('asset');
    const checking = accounts.find((a) => a.accountNumber === '2801234567/2010')!;
    const { statement } = parseStatementFile(
      encodeCp1250(csobCsv({ account: '2801234567/2010', rows: [{ date: '2026-12-09', amount: '-10.00', id: 'F-1' }, { date: '2026-12-09', amount: '-20.00', id: 'F-2' }] })),
    );
    const plan = planImport(statement.rows, await loadImportContext(ds, checking, accounts, statement.start!, statement.end!));
    const broken = { ...plan[0], budgetId: '424242' }; // unknown budget: the demo rejects it like the server would
    const result = await writeImport(ds, [broken, plan[1]], checking);
    expect(result.items.map((i) => i.status)).toEqual(['failed', 'done']);
    expect(result.items[0].error?.kind).toBe('validation');
  });
});
