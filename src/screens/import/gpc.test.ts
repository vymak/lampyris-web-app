import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { findAccountByNumber } from './accountNumbers';
import { isGpc } from './gpc';
import { parseStatementFile, parseStatementText } from './parseStatement';
import { StatementError } from './statement';
import { CAMT_SAMPLE, CSOB_SAMPLE, GPC_CSOB_EXTENDED_SAMPLE, GPC_SAMPLE, KB_SAMPLE, camt053Xml, encodeCp1250, gpcFile } from './testStatements';

beforeEach(() => setLanguageForTests('cs'));

/** The message of the StatementError [block] throws. */
function failure(block: () => unknown): StatementError {
  try {
    block();
  } catch (e) {
    expect(e).toBeInstanceOf(StatementError);
    return e as StatementError;
  }
  throw new Error('no error');
}

const lines = (text: string) => text.split('\r\n');
const withLine = (text: string, index: number, change: (line: string) => string) => {
  const all = lines(text);
  all[index] = change(all[index]);
  return all.join('\r\n');
};
const put = (line: string, from: number, value: string) => line.slice(0, from - 1) + value + line.slice(from - 1 + value.length);

describe('card payments of ČSOB', () => {
  it('take the merchant, the day of the purchase and the foreign amount from the message', () => {
    const text = 'Misto: HOSTING HOSTING.TEST Castka: 8.2 USD 10.12.2026';
    const s = parseStatementText(gpcFile({
      account: '283746519', name: 'X',
      statements: [{ number: 1, date: '2026-12-15', opening: '1000.00', items: [{ date: '2026-12-14', amount: '-189.25', document: '7', texts: [text.slice(0, 35), text.slice(35)] }] }],
    }));
    const [r] = s.rows;
    expect([r.date, r.valueDate, r.description, r.foreignAmount?.toString(), r.foreignCurrency]).toEqual(['2026-12-14', '2026-12-10', 'HOSTING HOSTING.TEST', '8.2', 'USD']);
    expect(r.notes).toContain('Castka: 8.2 USD');
  });

  it('are read the same way from XML', () => {
    const xml = camt053Xml({ iban: 'CZ9203000000000283746519', from: '2026-12-01', to: '2026-12-15', statements: [[{ date: '2026-12-14', amount: '-189.25', id: 'C-1', message: 'Misto: HOSTING HOSTING.TEST Castka: 8.2 USD 10.12.2026' }]] });
    const [r] = parseStatementText(xml).rows;
    expect([r.date, r.valueDate, r.description, r.foreignAmount?.toString(), r.foreignCurrency]).toEqual(['2026-12-14', '2026-12-10', 'HOSTING HOSTING.TEST', '8.2', 'USD']);
  });
});

describe('GPC', () => {
  it('writes records of exactly 128 characters (fixture check)', () => {
    expect(lines(GPC_SAMPLE).filter((l) => l !== '').every((l) => l.length === 128)).toBe(true);
    expect(isGpc(GPC_SAMPLE)).toBe(true);
    expect(isGpc(KB_SAMPLE)).toBe(false);
  });

  it('reads a Windows-1250 file with two statements, symbols, reversals and additional texts', () => {
    const { statement: s, encoding } = parseStatementFile(encodeCp1250(GPC_SAMPLE));
    expect(encoding).toBe('windows-1250');
    expect(s.format).toBe('GPC');
    // The file has no bank code: the account matches an own account without it.
    expect(s.accountNumber).toBe('283746519');
    expect(findAccountByNumber(s.accountNumber, [{ accountNumber: '283746519/0300', iban: null }])).not.toBeNull();
    expect([s.start, s.end, s.currency]).toEqual(['2026-12-02', '2026-12-10', 'CZK']);
    expect(s.closingBalance?.toFixed(2)).toBe('38073.55');
    expect(s.rows.map((r) => [r.date, r.amount.toFixed(2), r.externalId])).toEqual([
      ['2026-12-02', '-1249.00', '283746519:1001'],
      ['2026-12-05', '5000.00', '283746519:1002'],
      ['2026-12-05', '120.00', '283746519:1004'],
      ['2026-12-09', '-899.00', '283746519:1003'],
      ['2026-12-10', '-50.00', '283746519:1005'],
      // The same document number twice in one file stays unique (and stable for the same file).
      ['2026-12-10', '-10.00', '283746519:1005#2'],
    ]);
    const [card, incoming, reversal, order] = s.rows;
    expect(card).toMatchObject({ valueDate: '2026-12-01', description: 'Lékárna U Zlatého ha', counterpartyAccount: null, notes: 'Platba kartou 01.12.2026' });
    expect(incoming).toMatchObject({ counterpartyAccount: '123456789/0100', counterpartyName: 'NOVAK JAN', notes: 'VS:202612 | Na spoření' });
    expect(reversal).toMatchObject({ operation: 'Storno', notes: 'Storno | Vrácení platby obj. 55821' });
    expect(order).toMatchObject({ counterpartyAccount: '2001234567/2010', notes: 'VS:7788990011 | KS:308', description: 'Elektrárna Sever a.s' });
  });

  it('uses the 078 text as the description when an item has no name', () => {
    const text = gpcFile({
      account: '19-2000145399',
      name: 'TEST',
      statements: [{ number: 1, date: '2026-12-03', opening: '0', items: [{ date: '2026-12-03', amount: '-5.00', document: '7', texts: ['Úrok z debetu'] }] }],
    });
    const [row] = parseStatementText(text).rows;
    expect(row.description).toBe('Úrok z debetu');
    expect(parseStatementText(text).accountNumber).toBe('19-2000145399');
  });

  describe('stops with the line and the reason when the file differs', () => {
    it('an unknown record type', () => {
      const e = failure(() => parseStatementText(GPC_SAMPLE.replace('\r\n078', '\r\n099')));
      expect(e.code).toBe('malformed');
      expect(e.message).toBe('Řádek 3: neznámý typ záznamu „099“');
    });

    it('an amount that is not a number', () => {
      const e = failure(() => parseStatementText(withLine(GPC_SAMPLE, 1, (l) => put(l, 49, '00000012A900'))));
      expect(e.message).toBe('Řádek 2: pole „částka“ má neplatnou hodnotu „00000012A900“');
    });

    it('an unknown accounting code', () => {
      const e = failure(() => parseStatementText(withLine(GPC_SAMPLE, 1, (l) => put(l, 61, '3'))));
      expect(e.message).toBe('Řádek 2: neznámý kód účtování „3“ (čekáno 1, 2, 4 nebo 5)');
    });

    it('an impossible date', () => {
      const e = failure(() => parseStatementText(withLine(GPC_SAMPLE, 1, (l) => put(l, 123, '311126'))));
      expect(e.message).toContain('Řádek 2: pole „datum zaúčtování“');
    });

    it('a record longer than 128 characters', () => {
      const e = failure(() => parseStatementText(withLine(GPC_SAMPLE, 0, (l) => `${l}X`)));
      expect(e.message).toBe('Řádek 1: záznam má 129 znaků, povoleno je nejvýš 128');
    });

    it('an item of another account', () => {
      const e = failure(() => parseStatementText(withLine(GPC_SAMPLE, 1, (l) => put(l, 4, '0000009999999999'))));
      expect(e.message).toBe('Řádek 2: účet 0000009999999999 se liší od účtu výpisu 0000000283746519');
    });

    it('an additional record before any item', () => {
      const text = withLine(GPC_SAMPLE, 1, () => `078${'x'.repeat(70)}`.padEnd(128, ' '));
      expect(failure(() => parseStatementText(text)).message).toBe('Řádek 2: doplňující záznam bez předchozí položky 075');
    });

    it('items that do not add up to the statement balances (e.g. a misread sign)', () => {
      const text = gpcFile({
        account: '283746519',
        name: 'X',
        statements: [{ number: 7, date: '2026-12-03', opening: '100.00', closing: '90.00', items: [{ date: '2026-12-03', amount: '10.00', document: '1' }] }],
      });
      expect(failure(() => parseStatementText(text)).message).toBe(
        'Řádek 1: výpis č. 7: počáteční zůstatek 100.00 a položky 10.00 nedávají konečný zůstatek 90.00',
      );
    });

    it('the error says nothing was imported', () => {
      const e = failure(() => parseStatementText(GPC_SAMPLE.replace('\r\n078', '\r\n099')));
      expect(e.code).toBe('malformed');
    });
  });
});

describe('CSV and camt.053 stop at the row that cannot be read', () => {
  it('KB+: a bad amount names the line, the column and the value', () => {
    const e = failure(() => parseStatementText(KB_SAMPLE.replace('-459,90;-459,90', 'abc;-459,90')));
    expect(e.message).toBe('Řádek 8: sloupec „Castka“ má neplatnou hodnotu „abc“');
  });

  it('KB+: a missing column is reported at the header', () => {
    const e = failure(() => parseStatementText(KB_SAMPLE.replace(';Castka;', ';Suma;')));
    expect(e.message).toBe('Řádek 7: chybí sloupec „castka“');
  });

  it('ČSOB: a row of another account and a bad date', () => {
    const other = CSOB_SAMPLE.split('\r\n');
    other[2] = other[2].replace('283746519/0300', '111111111/0300');
    expect(failure(() => parseStatementText(other.join('\r\n'))).message).toBe('Řádek 3: účet 111111111/0300 se liší od účtu výpisu 283746519/0300');
    expect(failure(() => parseStatementText(CSOB_SAMPLE.replace('05.12.2026', '5/12/2026'))).message).toBe(
      'Řádek 3: sloupec „datum zaúčtování“ má neplatnou hodnotu „5/12/2026“',
    );
  });

  it('camt.053: a bad sign, a batch that does not add up and balances that do not match', () => {
    expect(failure(() => parseStatementText(CAMT_SAMPLE.replace('<CdtDbtInd>CRDT</CdtDbtInd><Sts>', '<CdtDbtInd>XX</CdtDbtInd><Sts>'))).message).toBe(
      'Položka 2: prvek CdtDbtInd má neplatnou hodnotu „XX“',
    );
    expect(failure(() => parseStatementText(CAMT_SAMPLE.replace('<Amt Ccy="CZK">350.00</Amt>', '<Amt Ccy="CZK">351.00</Amt>'))).message).toBe(
      'Položka 3: části hromadné platby dávají -501.00, platba je -500.00',
    );
    const xml = camt053Xml({ iban: 'CZ9203000000000283746519', from: '2026-12-01', to: '2026-12-10', opening: '100.00', closing: '50.00', statements: [[{ date: '2026-12-02', amount: '-10.00', id: 'A' }]] });
    expect(failure(() => parseStatementText(xml)).message).toBe('Položka 1: počáteční zůstatek 100.00 a pohyby -10.00 nedávají konečný zůstatek 50.00');
  });
});

describe('GPC as ČSOB exports it (extended ABO with 076 records)', () => {
  it('reads ids, payment types, messages and names like the real file', () => {
    const { statement: s } = parseStatementFile(encodeCp1250(GPC_CSOB_EXTENDED_SAMPLE));
    expect(lines(GPC_CSOB_EXTENDED_SAMPLE).filter((l) => l !== '').every((l) => l.length === 128)).toBe(true);
    expect(s.accountNumber).toBe('283746004');
    expect(s.closingBalance?.toFixed(2)).toBe('21599.00');
    expect(s.rows.map((r) => [r.amount.toFixed(2), r.counterpartyAccount, r.counterpartyName, r.description, r.externalId, r.notes])).toEqual([
      ['-2000.00', '1234567004/0300', 'Jan Novák', 'Jan Novák', '31000000000000000000000101', 'Odchozí úhrada okamžitá'],
      ['18150.00', '19-2400111008/0800', 'PIXELMILL S.R.O.', 'PIXELMILL S.R.O.', 'SCa1b2c3d4e5f6a7b8c9d0e1f2', 'Příchozí úhrada | Příkaz k úhradě z 2400111008 | VS:202611 | Faktura 202611'],
      // The name field holds the cut payment type: the message describes the payment.
      ['-349.00', '7700444018/2010', null, 'QR', '31000000000000000000000103', 'Odchozí úhrada okamžitá | VS:88001'],
      ['-4759.00', '3300222004/0710', null, 'POJISTNE - NOVAK', '4400000000000000SBBIZA4711', 'Trvalý příkaz elektronicky | VS:7701015555 | KS:558'],
      ['-3143.00', '5500333007/0100', null, 'ZDRAVOTNI - NOVAK JAN', '4400000000000000SBBS123456', 'Trvalý příkaz elektronicky | VS:7701015555'],
      ['1200.00', '19-8800555000/0600', 'KRATOCHVILOVA ANNA', 'KRATOCHVILOVA ANNA', '31000000000000000000000106', 'Příchozí úhrada okamžitá | VS:202612 | Faktura 202612'],
    ]);
    expect(s.rows.map((r) => r.operation)).toEqual([
      'Odchozí úhrada okamžitá', 'Příchozí úhrada', 'Odchozí úhrada okamžitá', 'Trvalý příkaz elektronicky', 'Trvalý příkaz elektronicky', 'Příchozí úhrada okamžitá',
    ]);
  });

  it('stops when the items do not match the header turnovers', () => {
    // The header's debit turnover differs from the items (the balances still add up).
    const text = withLine(GPC_CSOB_EXTENDED_SAMPLE, 0, (l) => put(l, 76, '00000001025200'));
    expect(failure(() => parseStatementText(text)).message).toBe(
      'Řádek 1: výpis č. 23: výdaje položek 10251.00 ≠ debetní obrat 10252.00 nebo příjmy položek 19350.00 ≠ kreditní obrat 19350.00',
    );
  });

  it('stops at a 076 record without an item', () => {
    const all = lines(GPC_CSOB_EXTENDED_SAMPLE);
    const text = [all[0], all[2], ...all.slice(1)].join('\r\n');
    expect(failure(() => parseStatementText(text)).message).toBe('Řádek 2: doplňující záznam bez předchozí položky 075');
  });
});
