import { beforeEach, describe, expect, it } from 'vitest';
import type { Account, Currency, Rule, TransactionGroup, TransactionSplit, TransactionType } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { canImport, draftOf, isPlain, missingCurrency, needsCategory, planImport, rowsToImport, selectAll, withAiChoice, type ImportContext } from './importPlan';
import type { StatementRow } from './statement';
import { HistoryIndex, ruleHint, sameParty, simplify } from './suggestions';

beforeEach(() => setLanguageForTests('cs'));

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };

function account(id: string, name: string, accountNumber: string | null, iban: string | null = null): Account {
  return {
    id, name, type: 'ASSET', role: 'defaultAsset', currency: CZK, balance: new Big(0), balanceInPrimary: null, active: true, includeInNetWorth: true,
    accountNumber, iban, liabilityType: null, liabilityDirection: null, notes: null, lastActivity: null, order: null, groupTitle: null, groupId: null,
  };
}

const CHECKING = account('1', 'Běžný účet', '123456789/0100');
const SAVINGS = account('2', 'Spořicí účet', null, 'CZ9203000000000283746519');

let nextId = 100;
function tx(type: TransactionType, date: string, amount: string, fields: Partial<TransactionSplit> = {}): TransactionGroup {
  const id = String(nextId++);
  const out = type === 'WITHDRAWAL' || (type === 'TRANSFER' && fields.sourceId !== SAVINGS.id && fields.destinationId !== CHECKING.id);
  return {
    id,
    title: null,
    splits: [
      {
        journalId: `j${id}`, type, date: `${date}T00:00:00+01:00`, amount: new Big(amount), currency: CZK, foreignAmount: null, foreignCurrency: null,
        description: 'x', sourceId: out ? CHECKING.id : '50', sourceName: out ? CHECKING.name : 'Payer', sourceType: null,
        destinationId: out ? '60' : CHECKING.id, destinationName: out ? 'Shop' : CHECKING.name, destinationType: null,
        categoryId: null, categoryName: null, budgetId: null, budgetName: null, subscriptionId: null, subscriptionName: null, tags: [], notes: null,
        reconciled: false, hasAttachments: false, order: 0, externalId: null, ...fields,
      },
    ],
  };
}

function row(index: number, date: string, amount: string, fields: Partial<StatementRow> = {}): StatementRow {
  return {
    index, date, valueDate: date, amount: new Big(amount), currency: 'CZK', counterpartyAccount: null, counterpartyName: null, description: `row ${index}`,
    operation: null, bankCategory: null, externalId: null, foreignAmount: null, foreignCurrency: null, notes: null, ...fields,
  };
}

const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  account: CHECKING,
  ownAccounts: [CHECKING, SAVINGS],
  existing: [],
  history: [],
  rules: [],
  budgets: [{ id: '7', name: 'Domácnost' }, { id: '8', name: 'Zábava' }],
  ...over,
});

describe('the choices of the AI', () => {
  const choice = { category: 'Restaurace', budget: { id: '7', name: 'Domácnost' } };

  it('fill only empty fields', () => {
    const [r] = planImport([row(0, '2026-12-02', '-50')], ctx());
    expect(needsCategory(r)).toBe(true);
    expect(needsCategory({ ...r, selected: false })).toBe(false);
    expect(withAiChoice(r, choice)).toMatchObject({ categoryName: 'Restaurace', budgetId: '7', budgetName: 'Domácnost', suggestedBy: 'ai' });
    expect(withAiChoice({ ...r, categoryName: 'Knihy' }, choice)).toMatchObject({ categoryName: 'Knihy', budgetId: '7' });
    const complete = { ...r, categoryName: 'Knihy', budgetId: '8' };
    expect(needsCategory(complete)).toBe(false);
    expect(withAiChoice(complete, choice)).toBe(complete);
    expect(withAiChoice(r, { category: null, budget: null })).toBe(r);
  });

  it('give income no budget and leave transfers and duplicates alone', () => {
    const plan = planImport([row(0, '2026-12-02', '50'), row(1, '2026-12-02', '-9', { counterpartyAccount: '283746519/0300' })], ctx());
    expect(withAiChoice(plan[0], choice)).toMatchObject({ categoryName: 'Restaurace', budgetId: '' });
    expect(plan[1].type).toBe('TRANSFER');
    expect(needsCategory(plan[1])).toBe(false);
    expect(needsCategory({ ...plan[0], batchDuplicate: true })).toBe(false);
  });
});

describe('card payments from e-mails', () => {
  const card = (index: number, time: string) => row(index, '2026-12-15', '-45', { valueDate: null, cardStamp: `15.12.2026 ${time}`, notes: `Platba kartou | Autorizace 15.12.2026 ${time}` });
  const stored = (time: string) => tx('WITHDRAWAL', '2026-12-15', '45', { notes: `Platba kartou *1234 | Autorizace 15.12.2026 ${time}` });

  it('keep two equal payments of one day apart and find the same one again', () => {
    const morning = stored('08:00:00');
    const plan = planImport([card(0, '15:00:00'), card(1, '08:00:00')], ctx({ existing: [morning] }));
    expect(plan.map((r) => [r.duplicate?.group.id ?? null, r.nearMatch?.id ?? null, r.selected])).toEqual([[null, null, true], [morning.id, null, false]]);
  });

  it('match a payment typed by hand, and a later statement matches them', () => {
    const typed = tx('WITHDRAWAL', '2026-12-15', '45');
    expect(planImport([card(0, '15:00:00')], ctx({ existing: [typed] }))[0].duplicate?.group.id).toBe(typed.id);
    const fromMail = stored('15:00:00');
    expect(planImport([row(0, '2026-12-17', '-45', { valueDate: '2026-12-15', externalId: 'B-9' })], ctx({ existing: [fromMail] }))[0].duplicate?.group.id).toBe(fromMail.id);
  });

  it('are stored with their time', () => {
    const [r] = planImport([card(0, '15:04:59')], ctx());
    expect(draftOf(r, CHECKING).splits[0].date).toMatch(/^2026-12-15T15:04:00/);
  });
});

describe('payments booked days later', () => {
  it('match by the day of the purchase', () => {
    const typed = tx('WITHDRAWAL', '2026-12-10', '189.25', { destinationName: 'Hosting' });
    const [r] = planImport([row(0, '2026-12-14', '-189.25', { valueDate: '2026-12-10', externalId: 'B-1', description: 'HOSTING HOSTING.TEST' })], ctx({ existing: [typed] }));
    expect([r.duplicate?.group.id, r.duplicate?.reason, r.selected]).toEqual([typed.id, 'amountDate', false]);
  });

  it('give a stored payment to the row bought on that day, not to one booked on it', () => {
    const typed = tx('WITHDRAWAL', '2026-12-12', '45');
    const plan = planImport(
      [row(0, '2026-12-12', '-45', { valueDate: '2026-12-10', externalId: 'A' }), row(1, '2026-12-14', '-45', { valueDate: '2026-12-12', externalId: 'B' })],
      ctx({ existing: [typed] }),
    );
    expect(plan.map((r) => r.duplicate?.group.id ?? null)).toEqual([null, typed.id]);
  });

  it('are flagged up to 7 days away at the same counterparty, never matched silently', () => {
    const typed = tx('WITHDRAWAL', '2026-12-07', '189.25', { destinationName: 'Hosting' });
    const plan = (date: string, description = 'HOSTING HOSTING.TEST') => planImport([row(0, date, '-189.25', { description })], ctx({ existing: [typed] }))[0];
    expect([plan('2026-12-14').duplicate, plan('2026-12-14').nearMatch?.id, plan('2026-12-14').selected]).toEqual([null, typed.id, false]);
    expect(plan('2026-12-15').nearMatch).toBeNull();
    expect(plan('2026-12-14', 'Pekárna').nearMatch).toBeNull();
  });
});

describe('duplicates', () => {
  it('match by external id first, then by signed amount and the closest date within 3 days', () => {
    const byId = tx('WITHDRAWAL', '2026-11-20', '99', { externalId: 'B-1' }); // date far away: the id decides
    const near = tx('WITHDRAWAL', '2026-12-04', '459.9');
    const nearer = tx('WITHDRAWAL', '2026-12-03', '459.9');
    const deposit = tx('DEPOSIT', '2026-12-05', '459.9');
    const plan = planImport(
      [row(0, '2026-12-02', '-99', { externalId: 'B-1' }), row(1, '2026-12-02', '-459.90'), row(2, '2026-12-02', '-459.90'), row(3, '2026-12-02', '-459.90')],
      ctx({ existing: [near, byId, nearer, deposit] }),
    );
    expect(plan.map((r) => [r.duplicate?.group.id ?? null, r.duplicate?.reason ?? null])).toEqual([
      [byId.id, 'externalId'],
      [nearer.id, 'amountDate'],
      [near.id, 'amountDate'],
      [null, null], // the deposit has the opposite sign; each group matches once
    ]);
    expect(plan.map((r) => r.selected)).toEqual([false, false, false, true]);
  });

  it('use the value date too, and never a group with another external id', () => {
    const card = tx('WITHDRAWAL', '2026-11-25', '80');
    const other = tx('WITHDRAWAL', '2026-12-02', '45', { externalId: 'B-7' });
    const plan = planImport(
      [row(0, '2026-12-01', '-80', { valueDate: '2026-11-27' }), row(1, '2026-12-02', '-45', { externalId: 'B-8' }), row(2, '2026-12-02', '-45')],
      ctx({ existing: [card, other] }),
    );
    expect(plan[0].duplicate?.group.id).toBe(card.id);
    expect(plan[1].duplicate).toBeNull();
    // The group is taken by the row without an id, so the other row stays new.
    expect(plan[1].nearMatch).toBeNull();
    // A row without an id may still match a group that has one (stored by another import or by hand).
    expect(plan[2].duplicate?.group.id).toBe(other.id);
  });

  it('flag the same amount with another bank id (e.g. imported before from another format) for a manual decision', () => {
    const fromCsv = tx('WITHDRAWAL', '2026-12-02', '45', { externalId: 'CSOB-9001' });
    const [r] = planImport([row(0, '2026-12-02', '-45', { externalId: '31000000000000000000000101' })], ctx({ existing: [fromCsv] }));
    expect(r.duplicate).toBeNull();
    expect(r.nearMatch?.id).toBe(fromCsv.id);
    expect(r.selected).toBe(false);
  });

  it('only flag the same bank id with another amount: some ids are document numbers that start again', () => {
    const old = tx('WITHDRAWAL', '2026-12-01', '900', { externalId: '1' });
    const [r] = planImport([row(0, '2026-12-02', '-45', { externalId: '1' })], ctx({ existing: [old] }));
    expect([r.duplicate, r.nearMatch?.id, r.selected, canImport(r), isPlain(r)]).toEqual([null, old.id, false, true, false]);
    const [plain] = planImport([row(1, '2026-12-02', '-7')], ctx());
    expect(selectAll([r, { ...plain, selected: false }], true).map((x) => x.selected)).toEqual([false, true]);
    expect(selectAll([{ ...r, selected: true }, plain], false).map((x) => x.selected)).toEqual([false, false]);
  });

  it('flag a similar transaction with another amount for a manual decision', () => {
    const phone = tx('WITHDRAWAL', '2026-12-03', '700', { destinationName: 'Táta - telefon' });
    const plan = planImport([row(0, '2026-12-04', '-850', { counterpartyName: 'TÁTA - TELEFON' })], ctx({ existing: [phone] }));
    expect(plan[0].duplicate).toBeNull();
    expect(plan[0].nearMatch?.id).toBe(phone.id);
    expect(plan[0].selected).toBe(false);
  });
});

describe('transfers', () => {
  it('recognise own accounts by number or IBAN in both directions', () => {
    const plan = planImport(
      [row(0, '2026-12-05', '-5000', { counterpartyAccount: '283746519/0300' }), row(1, '2026-12-06', '200', { counterpartyAccount: 'CZ9203000000000283746519' })],
      ctx(),
    );
    expect(plan.map((r) => [r.type, r.transferAccount?.id])).toEqual([
      ['TRANSFER', SAVINGS.id],
      ['TRANSFER', SAVINGS.id],
    ]);
    expect(draftOf(plan[0], CHECKING).splits[0]).toMatchObject({ sourceId: CHECKING.id, destinationId: SAVINGS.id, categoryName: null, budgetId: null });
    expect(draftOf(plan[1], CHECKING).splits[0]).toMatchObject({ sourceId: SAVINGS.id, destinationId: CHECKING.id });
  });

  it('find a transfer stored from the other account as a duplicate', () => {
    const stored = tx('TRANSFER', '2026-12-05', '5000', { sourceId: CHECKING.id, destinationId: SAVINGS.id, sourceName: CHECKING.name, destinationName: SAVINGS.name });
    const plan = planImport([row(0, '2026-12-05', '-5000', { counterpartyAccount: '283746519/0300' })], ctx({ existing: [stored] }));
    expect(plan[0].duplicate?.group.id).toBe(stored.id);
  });
});

describe('currencies', () => {
  const EUR: Currency = { id: '2', code: 'EUR', symbol: '€', decimals: 2, name: 'Euro' };
  const amounts = (d: ReturnType<typeof draftOf>) => [d.splits[0].amount.toFixed(), d.splits[0].foreignAmount?.toFixed(), d.splits[0].foreignCurrencyCode];

  it('a row in another currency needs the amount in the one of the account', () => {
    const [r] = planImport([row(0, '2026-12-02', '-10', { currency: 'EUR' })], ctx());
    expect([missingCurrency(r), canImport(r), rowsToImport([r])]).toEqual(['CZK', false, []]);
    expect(() => draftOf(r, CHECKING)).toThrow();
    const entered = { ...r, enteredAmount: new Big('247') };
    expect(rowsToImport([entered])).toHaveLength(1);
    expect(amounts(draftOf(entered, CHECKING))).toEqual(['247', '10', 'EUR']);
    // The stored one is found again by its foreign amount, not by an equal number of crowns.
    const stored = tx('WITHDRAWAL', '2026-12-02', '247', { foreignAmount: new Big('10'), foreignCurrency: EUR });
    const crowns = tx('WITHDRAWAL', '2026-12-02', '10');
    expect(planImport([r.row], ctx({ existing: [crowns, stored] }))[0].duplicate?.group.id).toBe(stored.id);
  });

  it('a transfer between currencies sends the amount of the source and the foreign one of the destination', () => {
    const euro = { ...SAVINGS, currency: EUR };
    const planned = (amount: string) => planImport([row(0, '2026-12-05', amount, { counterpartyAccount: '283746519/0300' })], ctx({ ownAccounts: [CHECKING, euro] }))[0];
    expect([missingCurrency(planned('-2500')), canImport(planned('-2500'))]).toEqual(['EUR', false]);
    expect(amounts(draftOf({ ...planned('-2500'), enteredAmount: new Big('100') }, CHECKING))).toEqual(['2500', '100', 'EUR']);
    expect(amounts(draftOf({ ...planned('2500'), enteredAmount: new Big('100') }, CHECKING))).toEqual(['100', '2500', 'CZK']);
  });
});

describe('suggestions', () => {
  it('learn category, budget and the existing account name from earlier transactions', () => {
    const history = [
      tx('WITHDRAWAL', '2026-10-01', '400', { destinationName: 'Rohlik.cz', categoryName: 'Potraviny', budgetId: '7' }),
      tx('WITHDRAWAL', '2026-10-08', '500', { destinationName: 'Rohlik.cz', categoryName: 'Potraviny', budgetId: '7' }),
      tx('WITHDRAWAL', '2026-10-15', '300', { destinationName: 'Rohlik.cz', categoryName: 'Drogerie' }),
      tx('DEPOSIT', '2026-10-15', '45000', { sourceName: 'ACME Servis s.r.o.', categoryName: 'Mzda' }),
    ];
    const plan = planImport(
      [row(0, '2026-12-02', '-459.9', { description: 'ROHLIK.CZ' }), row(1, '2026-12-03', '45210', { counterpartyName: 'ACME SERVIS S.R.O.' }), row(2, '2026-12-03', '-10', { description: 'Unknown' })],
      ctx({ history }),
    );
    expect(plan[0]).toMatchObject({ categoryName: 'Potraviny', budgetId: '7', counterparty: 'Rohlik.cz', suggestedBy: 'history' });
    expect(plan[1]).toMatchObject({ categoryName: 'Mzda', budgetId: '', counterparty: 'ACME Servis s.r.o.', type: 'DEPOSIT' });
    expect(plan[2]).toMatchObject({ categoryName: '', budgetId: '', counterparty: 'Unknown', suggestedBy: null });
  });

  it('prefer store rules with simple triggers; skip rules they cannot evaluate', () => {
    const rule = (id: string, fields: Partial<Rule>): Rule => ({
      id, groupId: '1', groupTitle: null, title: id, description: null, order: 0, active: true, strict: true, stopProcessing: false,
      moment: 'store-journal', triggers: [], actions: [], ...fields,
    });
    const trigger = (type: string, value: string, prohibited = false) => ({ type, value, prohibited, active: true, stopProcessing: false });
    const action = (type: string, value: string) => ({ type, value, active: true, stopProcessing: false });
    const rules = [
      rule('notes', { triggers: [trigger('notes_contains', 'x'), trigger('description_contains', 'rohlik')], actions: [action('set_category', 'Wrong')] }),
      rule('manual', { moment: 'manual-activation', triggers: [trigger('description_contains', 'rohlik')], actions: [action('set_category', 'Wrong')] }),
      rule('shop', { triggers: [trigger('user_action', ''), trigger('description_contains', 'ROHLIK'), trigger('amount_more', '100')], actions: [action('set_category', 'Nákup online'), action('set_budget', 'domácnost')] }),
    ];
    const history = [tx('WITHDRAWAL', '2026-10-01', '400', { destinationName: 'Rohlik.cz', categoryName: 'Potraviny', budgetId: '8' })];
    const plan = planImport([row(0, '2026-12-02', '-459.9', { description: 'ROHLIK.CZ PRAHA' }), row(1, '2026-12-02', '-50', { description: 'rohlik.cz' })], ctx({ rules, history }));
    expect(plan[0]).toMatchObject({ categoryName: 'Nákup online', budgetId: '7', suggestedBy: 'rule' });
    // amount_more 100 fails: back to history.
    expect(plan[1]).toMatchObject({ categoryName: 'Potraviny', budgetId: '8', suggestedBy: 'history' });
    expect(ruleHint(rules, [], { type: 'WITHDRAWAL', description: 'nothing', sourceName: 'a', destinationName: 'b', amount: new Big(1) })).toBeNull();
  });

  it('compare names without case, accents and punctuation', () => {
    expect(simplify('ROHLÍK.CZ, Praha')).toBe('rohlik cz praha');
    expect(sameParty('Rohlik.cz', 'ROHLIK CZ PRAHA')).toBe(true);
    expect(sameParty('Bio', 'Biofarma')).toBe(false);
    expect(new HistoryIndex([]).lookup('WITHDRAWAL', ['x'])).toBeNull();
  });
});

describe('drafts', () => {
  it('carry the external id, notes, foreign amount and the counterparty by name', () => {
    const [w, d] = planImport(
      [
        row(0, '2026-12-08', '-312.15', { externalId: 'KB-4', notes: 'Platba kartou', foreignAmount: new Big('12.5'), foreignCurrency: 'EUR', counterpartyName: 'Bookshop' }),
        row(1, '2026-12-03', '1000', { counterpartyName: 'Payer' }),
      ],
      ctx(),
    );
    const withdrawal = draftOf({ ...w, categoryName: 'Knihy', budgetId: '7' }, CHECKING);
    expect(withdrawal.type).toBe('WITHDRAWAL');
    expect(withdrawal.splits[0]).toMatchObject({
      description: 'row 0', sourceId: CHECKING.id, destinationName: 'Bookshop', categoryName: 'Knihy', budgetId: '7', notes: 'Platba kartou',
      externalId: 'KB-4', foreignCurrencyCode: 'EUR',
    });
    expect(withdrawal.splits[0].amount.toFixed()).toBe('312.15');
    expect(withdrawal.splits[0].date.startsWith('2026-12-08T00:00:00')).toBe(true);
    const deposit = draftOf({ ...d, budgetId: '7' }, CHECKING);
    expect(deposit.splits[0]).toMatchObject({ sourceName: 'Payer', destinationId: CHECKING.id, budgetId: null, externalId: null });
    expect(rowsToImport([w, { ...d, selected: false }]).map((r) => r.key)).toEqual(['0']);
  });
});
