import { beforeEach, describe, expect, it } from 'vitest';
import type { ImapMessage } from '@/data/imapClient';
import type { Account, Currency, TransactionGroup } from '@/domain/models';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { zipOf } from '@/test/imapMail';
import type { ImportRow } from '../importPlan';
import type { StatementRow } from '../statement';
import { camt053Xml, csobCsv, encodeCp1250, encodeUtf8, gpcFile } from '../testStatements';
import { ZIP_ZIPCRYPTO } from './__fixtures__/zips';
import { cardMailText } from './testCardMails';
import { ackableMessages, batchDuplicates, filesOfMessage, rowId, type PlannedFile } from './emailSync';

beforeEach(() => setLanguageForTests('cs'));

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const DAY = '2026-12-10';

function message(attachments: ImapMessage['attachments'], id = '<m1@test>'): ImapMessage {
  return { folder: 'INBOX', uid: 1, uidValidity: '7', messageId: id, trackingId: id, from: 'vypisy@csob.cz', subject: 'Výpis', date: null, ruleId: 'r', attachments };
}

const CSV = csobCsv({ account: '2801234567/2010', rows: [{ date: DAY, amount: '-127.30', id: 'U-1', operation: 'Platba kartou', place: 'Papírnictví' }] });
const CAMT = camt053Xml({ iban: 'CZ1120100000002801234567', from: DAY, to: DAY, statements: [[{ date: DAY, amount: '-88.00', id: 'U-2', counterpartyName: 'Kavárna' }]] });
const RULE = { extensions: ['gpc', 'xml', 'csv'] };

describe('filesOfMessage', () => {
  it('reads plain attachments and the statements inside a ZIP; other files in the ZIP are ignored', async () => {
    const zip = zipOf([
      { name: 'vypisy/camt.xml', content: encodeUtf8(CAMT) },
      { name: 'podminky.pdf', content: '%PDF' },
    ]);
    const files = await filesOfMessage(message([
      { name: 'vypis.csv', size: 1, content: b64(encodeCp1250(CSV)) },
      { name: 'vypis.zip', size: 1, content: b64(zip) },
    ]), RULE, null);
    expect(files.map((f) => [f.name, f.archive, f.statement?.format ?? null, f.error])).toEqual([
      ['vypis.csv', null, 'CSOB_CSV', null],
      ['camt.xml', 'vypis.zip', 'CAMT053', null],
    ]);
    expect(files[0].encoding).toBe('windows-1250');
    expect(new Set(files.map((f) => f.key)).size).toBe(2);
  });

  it('gives every broken file its own error and keeps the others', async () => {
    const gpc = gpcFile({ account: '2801234567', name: 'X', statements: [{ number: 1, date: DAY, opening: '0', items: [{ date: DAY, amount: '-1.00', document: '1' }] }] });
    const broken = gpc.replace(/\r\n075(.{57})1/, (_m, middle: string) => `\r\n075${middle}3`);
    const files = await filesOfMessage(message([
      { name: 'zlomeny.gpc', size: 1, content: b64(encodeCp1250(broken)) },
      { name: 'neznamy.csv', size: 1, content: b64(encodeUtf8('a;b\n1;2\n')) },
      { name: 'velky.gpc', size: 9e6, error: 'too-large' },
      { name: 'heslo.zip', size: 1, content: ZIP_ZIPCRYPTO },
      { name: 'jen-pdf.zip', size: 1, content: b64(zipOf([{ name: 'a.pdf', content: '%PDF' }])) },
      { name: 'dobry.csv', size: 1, content: b64(encodeCp1250(CSV)) },
    ]), { extensions: ['gpc', 'csv'] }, null);
    expect(files.map((f) => [f.name, f.error?.code ?? null])).toEqual([
      ['zlomeny.gpc', 'malformed'],
      ['neznamy.csv', 'unknownFormat'],
      ['velky.gpc', 'tooLarge'],
      ['vypis.csv', 'passwordRequired'],
      ['jen-pdf.zip', 'noStatement'],
      ['dobry.csv', null],
    ]);
    expect(files[0].error?.detail).toContain('Řádek 2');
  });

  it('opens a password-protected ZIP with the rule password', async () => {
    // The fixture's vypis.csv is not a bank statement: it is read, then refused by the format check.
    const files = await filesOfMessage(message([{ name: 'heslo.zip', size: 1, content: ZIP_ZIPCRYPTO }]), { extensions: ['csv'] }, 'heslo123');
    expect(files.map((f) => [f.name, f.error?.code])).toEqual([['vypis.csv', 'unknownFormat']]);
    const wrong = await filesOfMessage(message([{ name: 'heslo.zip', size: 1, content: ZIP_ZIPCRYPTO }]), { extensions: ['csv'] }, 'spatne');
    expect(wrong[0].error?.code).toBe('passwordWrong');
  });
});

describe('card payments in the text', () => {
  const body = { html: false, text: cardMailText([{ at: '15.12.2026 17:02:05', amount: '294,00 CZK', place: 'Bistro' }, { at: '15.12.2026 17:07:27', amount: '67,15 CZK', place: 'Bistro' }]) };
  const csob = { extensions: [], cardPayments: 'csob' as const };
  const byAi = { extensions: [], cardPayments: 'ai' as const };

  it('are one more file of the message', async () => {
    const files = await filesOfMessage({ ...message([]), body }, csob, null);
    expect(files.map((f) => [f.statement?.format, f.statement?.rows.length, f.error])).toEqual([['CSOB_CARD_MAIL', 2, null]]);
  });

  it('are reported when missing, unless a statement is attached', async () => {
    const none = { html: false, text: 'Výpis v příloze.' };
    expect((await filesOfMessage({ ...message([]), body: none }, csob, null)).map((f) => f.error?.code)).toEqual(['noPayments']);
    expect((await filesOfMessage({ ...message([]), body: null }, csob, null)).map((f) => f.error?.code)).toEqual(['missing']);
    const attached = await filesOfMessage({ ...message([{ name: 'vypis.csv', size: 1, content: b64(encodeCp1250(CSV)) }]), body: none }, csob, null);
    expect(attached.map((f) => [f.name, f.error])).toEqual([['vypis.csv', null]]);
  });

  it('go to the AI only for such a rule, and its failure is shown', async () => {
    const seen: string[] = [];
    await filesOfMessage({ ...message([]), body }, csob, null, async () => Promise.reject(new Error('never')));
    const failedFile = await filesOfMessage({ ...message([]), body }, byAi, null, async (text) => {
      seen.push(text);
      throw new Error('Kvóta vyčerpána');
    });
    expect(seen).toHaveLength(1);
    expect(failedFile[0].error).toEqual({ code: 'ai', detail: 'Kvóta vyčerpána' });
    expect((await filesOfMessage({ ...message([]), body }, byAi, null))[0].error?.code).toBe('ai');
  });
});

// ---- batch duplicates and acknowledging ----

const CZK: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Czech koruna' };
const acc = (id: string): Account => ({
  id, name: `Účet ${id}`, type: 'ASSET', role: 'defaultAsset', currency: CZK, balance: new Big(0), balanceInPrimary: null, active: true, includeInNetWorth: true,
  accountNumber: null, iban: null, liabilityType: null, liabilityDirection: null, notes: null, lastActivity: null, order: null, groupTitle: null, groupId: null,
});

function row(key: string, amount: string, o: { id?: string | null; date?: string; transferTo?: Account; duplicate?: boolean } = {}): ImportRow {
  const statementRow: StatementRow = {
    index: Number(key), date: o.date ?? DAY, valueDate: null, amount: new Big(amount), currency: 'CZK', counterpartyAccount: null, counterpartyName: null,
    description: `Platba ${key}`, operation: null, bankCategory: null, externalId: o.id === undefined ? `ID-${key}` : o.id, foreignAmount: null, foreignCurrency: null, notes: null,
  };
  return {
    key, row: statementRow, type: o.transferTo ? 'TRANSFER' : new Big(amount).lt(0) ? 'WITHDRAWAL' : 'DEPOSIT', transferAccount: o.transferTo ?? null,
    duplicate: o.duplicate ? { group: { id: 'g', title: null, splits: [] } as unknown as TransactionGroup, reason: 'externalId' } : null,
    nearMatch: null, description: statementRow.description, counterparty: '', categoryName: '', budgetId: '', budgetName: null, notes: '', suggestedBy: null, selected: !o.duplicate, accountCurrency: 'CZK', enteredAmount: null,
  };
}

const file = (key: string, messageKey: string, accountId: string | null, rows: ImportRow[] | null, failed = false): PlannedFile => ({ key, messageKey, accountId, rows, failed });

describe('batchDuplicates', () => {
  it('finds the same bank id on the same account in a later file, not on another account', () => {
    const daily = file('a', 'm1', '1', [row('0', '-10', { id: 'X' }), row('1', '-20', { id: 'Y' })]);
    const monthly = file('b', 'm2', '1', [row('0', '-10', { id: 'X' }), row('1', '-30', { id: 'Z' })]);
    const other = file('c', 'm3', '2', [row('0', '-10', { id: 'X' })]);
    expect([...batchDuplicates([daily, monthly, other])]).toEqual([[rowId('b', '0'), rowId('a', '0')]]);
  });

  it('matches both sides of a transfer between own accounts', () => {
    const one = acc('1');
    const two = acc('2');
    const out = file('a', 'm1', '1', [row('0', '-500', { id: 'OUT', transferTo: two })]);
    const into = file('b', 'm2', '2', [row('0', '500', { id: 'IN', date: '2026-12-11', transferTo: one })]);
    expect([...batchDuplicates([out, into])]).toEqual([[rowId('b', '0'), rowId('a', '0')]]);
  });

  it('takes equal rows of one file for different payments', () => {
    const twice = (key: string, account: string, amount: string, other: Account) =>
      file(key, key, account, [row('0', amount, { id: `${key}-1`, transferTo: other }), row('1', amount, { id: `${key}-2`, transferTo: other })]);
    const out = twice('a', '1', '-500', acc('2'));
    expect(batchDuplicates([out]).size).toBe(0);
    // Each has its own other side in the statement of the second account.
    expect([...batchDuplicates([out, twice('b', '2', '500', acc('1'))])]).toEqual([[rowId('b', '0'), rowId('a', '0')], [rowId('b', '1'), rowId('a', '1')]]);

    const coffee = (key: string): ImportRow => {
      const r = row(key, '-40', { id: null });
      return { ...r, row: { ...r.row, description: 'Káva' } };
    };
    const daily = file('d', 'm1', '1', [coffee('0'), coffee('1')]);
    const monthly = file('m', 'm2', '1', [coffee('0'), coffee('1'), coffee('2')]);
    expect(batchDuplicates([daily]).size).toBe(0);
    expect([...batchDuplicates([daily, monthly])]).toEqual([[rowId('m', '0'), rowId('d', '0')], [rowId('m', '1'), rowId('d', '1')]]);
  });

  it('keeps a repeat a repeat after its first occurrence was imported in this sync', () => {
    const first = row('0', '-10', { id: 'X' });
    const imported: ImportRow = { ...first, duplicate: { group: { id: 'new' } as unknown as TransactionGroup, reason: 'imported' }, selected: false };
    const later = file('b', 'm2', '1', [row('0', '-10', { id: 'X' })]);
    expect([...batchDuplicates([file('a', 'm1', '1', [imported]), later])]).toEqual([[rowId('b', '0'), rowId('a', '0')]]);
  });

  it('compares rows without a bank id by day, amount and description, and ignores rows already in Firefly III', () => {
    const a = file('a', 'm1', '1', [row('0', '-10', { id: null }), row('1', '-5', { duplicate: true })]);
    const b = file('b', 'm2', '1', [row('0', '-10', { id: null }), row('1', '-5', { duplicate: true })]);
    expect([...batchDuplicates([a, b])]).toEqual([[rowId('b', '0'), rowId('a', '0')]]);
  });
});

describe('batchDuplicates with card payments from e-mails', () => {
  const card = (key: string, amount: string, stamp: string): ImportRow => {
    const r = row(key, amount, { id: null, date: '2026-12-15' });
    return { ...r, row: { ...r.row, cardStamp: stamp } };
  };

  it('prefers the statement, whichever e-mail came first, one row per payment', () => {
    const mail = file('mail', 'm1', '1', [card('0', '-45', '15.12.2026 08:00:00'), card('1', '-45', '15.12.2026 15:00:00'), card('2', '-99', '15.12.2026 16:00:00')]);
    const statement = file('st', 'm2', '1', [row('0', '-45', { id: 'A', date: '2026-12-16' }), row('1', '-99', { id: 'B', date: '2026-12-20' })]);
    // One of two equal payments is booked, the other is still its own; four days apart is another payment.
    expect([...batchDuplicates([mail, statement])]).toEqual([[rowId('mail', '0'), rowId('st', '0')]]);
  });

  it('gives way to a card payment the user took over or imported alone, but not once the statement is imported', () => {
    const payment = card('0', '-45', '15.12.2026 08:00:00');
    const booked = row('0', '-45', { id: 'A', date: '2026-12-15' });
    const done = (r: ImportRow): ImportRow => ({ ...r, duplicate: { group: { id: 'new' } as unknown as TransactionGroup, reason: 'imported' }, selected: false });
    const pair = (c: ImportRow, s: ImportRow) => [file('mail', 'm1', '1', [c]), file('st', 'm2', '1', [s])];
    const chosen = new Set([rowId('mail', '0')]);
    expect([...batchDuplicates(pair(payment, booked), chosen)]).toEqual([[rowId('st', '0'), rowId('mail', '0')]]);
    expect([...batchDuplicates(pair(done(payment), booked))]).toEqual([[rowId('st', '0'), rowId('mail', '0')]]);
    expect([...batchDuplicates(pair(payment, done(booked)), chosen)]).toEqual([[rowId('mail', '0'), rowId('st', '0')]]);
  });

  it('keeps two equal payments of one e-mail without a time', () => {
    const mail = file('a', 'm1', '1', [card('0', '-45', '15.12.2026 00:00:00'), card('1', '-45', '15.12.2026 00:00:00')]);
    expect(batchDuplicates([mail]).size).toBe(0);
  });

  it('does not match another account, and the same authorisation in two e-mails counts once', () => {
    const one = file('a', 'm1', '1', [card('0', '-45', '15.12.2026 08:00:00')]);
    const again = file('b', 'm2', '1', [card('0', '-45', '15.12.2026 08:00:00')]);
    const other = file('c', 'm3', '2', [row('0', '-45', { date: '2026-12-15' })]);
    expect([...batchDuplicates([one, again, other])]).toEqual([[rowId('b', '0'), rowId('a', '0')]]);
  });
});

describe('ackableMessages', () => {
  const imported = (r: ImportRow): ImportRow => ({ ...r, duplicate: { group: { id: 'new' } as unknown as TransactionGroup, reason: 'imported' }, selected: false });

  it('acknowledges a message only when every row of every file is in Firefly III', () => {
    const files = [
      file('a', 'm1', '1', [imported(row('0', '-1')), row('1', '-2', { duplicate: true })]),
      file('b', 'm2', '1', [imported(row('0', '-1')), row('1', '-3')]), // one row left out
      file('c', 'm3', null, null, true), // unreadable attachment
      file('d', 'm4', '1', [imported(row('0', '-4'))]),
      file('e', 'm4', null, [row('0', '-5')]), // second file without an account
    ];
    expect(ackableMessages(['m1', 'm2', 'm3', 'm4', 'm5'], files, new Map())).toEqual(['m1']);
  });

  it('counts a repeated row as covered when its first occurrence was imported', () => {
    const first = file('a', 'm1', '1', [imported(row('0', '-10'))]);
    const repeat = file('b', 'm2', '1', [{ ...row('0', '-10'), batchDuplicate: true, selected: false }]);
    const repeats = new Map([[rowId('b', '0'), rowId('a', '0')]]);
    expect(ackableMessages(['m1', 'm2'], [first, repeat], repeats)).toEqual(['m1', 'm2']);
    const failedFirst = file('a', 'm1', '1', [row('0', '-10')]);
    expect(ackableMessages(['m1', 'm2'], [failedFirst, repeat], repeats)).toEqual([]);
  });
});
