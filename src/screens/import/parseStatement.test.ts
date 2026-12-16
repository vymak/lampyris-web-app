import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { accountKeys, czechAccountFromIban, findAccountByNumber, normalizeAccount } from './accountNumbers';
import { isCamt053 } from './camt053';
import { csobCardDetails, parseCsv } from './csvStatements';
import { decodeStatement, parseStatementFile, parseStatementText } from './parseStatement';
import { StatementError } from './statement';
import { CAMT_SAMPLE, CSOB_SAMPLE, KB_SAMPLE, camt053Xml, encodeCp1250, encodeUtf8 } from './testStatements';
import { parseXml, textAt } from './xml';

beforeEach(() => setLanguageForTests('cs'));

const plain = (rows: { amount: { toFixed: () => string } }[]) => rows.map((r) => r.amount.toFixed());

describe('account numbers', () => {
  it('normalises numbers, prefixes, bank codes and Czech IBANs to one form', () => {
    expect(normalizeAccount(' 000019-2000145399 / 0800 ')).toBe('19-2000145399/0800');
    expect(normalizeAccount('123456789', '100')).toBe('123456789/0100');
    expect(normalizeAccount('0123456789')).toBe('123456789');
    expect(czechAccountFromIban('CZ65 0800 0000 1920 0014 5399')).toBe('19-2000145399/0800');
    expect(normalizeAccount('CZ6501000000000123456789')).toBe('123456789/0100');
    expect(normalizeAccount('DE89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
    expect(normalizeAccount('  ')).toBeNull();
    expect([...accountKeys('123456789/0100', 'CZ6501000000000123456789')]).toEqual(['123456789/0100', 'CZ6501000000000123456789']);
  });

  it('finds an own account by number or IBAN, and without a bank code only when unambiguous', () => {
    const accounts = [
      { id: '1', accountNumber: '123456789', iban: null },
      { id: '2', accountNumber: null, iban: 'CZ92 0300 0000 0002 8374 6519' },
      { id: '3', accountNumber: '2801234567/2010', iban: null },
      { id: '4', accountNumber: '2801234567/0800', iban: null },
    ];
    expect(findAccountByNumber('123456789/0100', accounts)?.id).toBe('1');
    expect(findAccountByNumber('283746519/0300', accounts)?.id).toBe('2');
    expect(findAccountByNumber('CZ9203000000000283746519', accounts)?.id).toBe('2');
    expect(findAccountByNumber('2801234567/2010', accounts)?.id).toBe('3');
    expect(findAccountByNumber('2801234567', accounts)).toBeNull(); // two candidates
    expect(findAccountByNumber('999/0100', accounts)).toBeNull();
    expect(findAccountByNumber(null, accounts)).toBeNull();
  });
});

describe('CSV', () => {
  it('splits quoted fields with separators, quotes and line breaks', () => {
    expect(parseCsv('a;"b;c";"d ""e"""\r\n"x\ny";2\n\n')).toEqual([['a', 'b;c', 'd "e"'], ['x\ny', '2']]);
  });

  it('reads the place and day of a ČSOB card payment', () => {
    expect(csobCardDetails('Místo: Kavárna U Mostu, Částka: 89,00 CZK 07.12.2026')).toMatchObject({ valueDate: '2026-12-07', merchant: 'Kavárna U Mostu', currency: 'CZK' });
    expect(csobCardDetails(null)).toEqual({ valueDate: null, merchant: null, amount: null, currency: null });
    // GPC and XML: no commas, no diacritics; GPC may cut the text inside the currency or the date.
    for (const text of ['Misto: HOSTING HOSTING.TEST Castka: 8.2 USD 10.12.2026', 'Misto: HOSTING HOSTING.TEST Castka: 8.2 U SD 10.12.20 26']) {
      const d = csobCardDetails(text);
      expect([d.valueDate, d.merchant, d.amount?.toString(), d.currency]).toEqual(['2026-12-10', 'HOSTING HOSTING.TEST', '8.2', 'USD']);
    }
  });
});

describe('KB+ CSV', () => {
  it('reads the account, period and rows', () => {
    const s = parseStatementText(KB_SAMPLE);
    expect(s.format).toBe('KB_CSV');
    expect(s.accountNumber).toBe('123456789/0100');
    expect(s.iban).toBe('CZ6501000000000123456789');
    expect([s.start, s.end, s.currency]).toEqual(['2026-12-01', '2026-12-10', 'CZK']);
    expect(plain(s.rows)).toEqual(['-459.9', '45210', '-5000', '-312.15']);
    const [card, salary, transfer, foreign] = s.rows;
    expect(card).toMatchObject({ date: '2026-12-02', valueDate: '2026-12-01', description: 'ROHLIK.CZ PRAHA', externalId: 'KB-0001', notes: 'Platba kartou', counterpartyAccount: null });
    expect(salary).toMatchObject({ counterpartyAccount: '19-2000145399/0800', counterpartyName: 'ACME SERVIS S.R.O.', description: 'Mzda 11/2026', notes: 'Příchozí úhrada | VS:202611' });
    expect(transfer.counterpartyAccount).toBe('283746519/0300');
    expect(foreign.description).toBe('BOOKSHOP; "LONDON"');
    expect(foreign.foreignAmount?.toFixed()).toBe('12.5');
    expect(foreign.foreignCurrency).toBe('EUR');
    expect(card.foreignAmount).toBeNull();
  });

  it('reads a Windows-1250 file the same as UTF-8', () => {
    const utf8 = parseStatementFile(encodeUtf8(KB_SAMPLE));
    const cp1250 = parseStatementFile(encodeCp1250(KB_SAMPLE));
    expect(utf8.encoding).toBe('utf-8');
    expect(cp1250.encoding).toBe('windows-1250');
    expect(cp1250.statement.rows.map((r) => r.notes)).toEqual(utf8.statement.rows.map((r) => r.notes));
    expect(cp1250.statement.rows[1].notes).toContain('Příchozí úhrada');
  });

  it('accepts a UTF-8 BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encodeUtf8(KB_SAMPLE)]);
    expect(parseStatementFile(bytes).statement.rows).toHaveLength(4);
  });
});

describe('ČSOB CSV', () => {
  it('reads the account from the rows, card places, transfers and symbols', () => {
    const s = parseStatementFile(encodeCp1250(CSOB_SAMPLE)).statement;
    expect(s.format).toBe('CSOB_CSV');
    expect(s.accountNumber).toBe('283746519/0300');
    expect([s.start, s.end]).toEqual(['2026-12-02', '2026-12-09']);
    const [card, incoming, order] = s.rows;
    expect(card).toMatchObject({ description: 'Lékárna U Zlatého hada', valueDate: '2026-12-01', bankCategory: 'Nákupy', externalId: 'CSOB-9001' });
    expect(card.notes).toBe('Platba kartou | Místo: Lékárna U Zlatého hada, Částka: 1249,00 CZK 01.12.2026');
    expect(incoming).toMatchObject({ counterpartyAccount: '123456789/0100', description: 'NOVAK JAN', amount: expect.anything() });
    expect(incoming.amount.toFixed()).toBe('5000');
    expect(order).toMatchObject({ counterpartyAccount: '2001234567/2010', notes: 'Trvalý příkaz | VS:7788990011' });
  });
});

describe('camt.053', () => {
  it('is recognised by its namespace', () => {
    expect(isCamt053(CAMT_SAMPLE)).toBe(true);
    expect(isCamt053('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"/>')).toBe(false);
  });

  it('reads the account IBAN, closing balance and booked entries of every statement', () => {
    const s = parseStatementText(CAMT_SAMPLE);
    expect(s.format).toBe('CAMT053');
    expect(s.iban).toBe('CZ9203000000000283746519');
    expect(s.accountNumber).toBe('283746519/0300');
    expect([s.start, s.end, s.currency]).toEqual(['2026-12-01', '2026-12-10', 'CZK']);
    expect(s.closingBalance?.toFixed()).toBe('38412.55');
    expect(s.skippedPending).toBe(1);
    expect(s.rows.map((r) => [r.date, r.amount.toFixed(), r.externalId])).toEqual([
      ['2026-12-02', '-1249', '261202-0001'],
      ['2026-12-05', '5000', '261205-0002'],
      // The batch entry gives one row per TxDtls with its own id.
      ['2026-12-07', '-150', '261207-0004-A'],
      ['2026-12-07', '-350', '261207-0004-B'],
      // The second Stmt element of the same account.
      ['2026-12-09', '-899', '261209-0003'],
    ]);
    const [card, incoming, batchA] = s.rows;
    expect(card).toMatchObject({ valueDate: '2026-12-01', description: 'Lékárna U Zlatého hada, Praha', operation: 'Platba kartou', counterpartyName: null });
    expect(incoming).toMatchObject({ counterpartyName: 'NOVAK JAN', counterpartyAccount: '123456789/0100', description: 'NOVAK JAN', notes: 'Příchozí úhrada | Na spoření' });
    expect(batchA).toMatchObject({ counterpartyName: 'Spolek Sokol & spol.', counterpartyAccount: '1234567890/0800', notes: 'Hromadná platba | Příspěvek <prosinec>' });
    expect(s.rows[4].notes).toBe('Trvalý příkaz | E2E:VS7788990011');
  });

  it('reads older versions (party name without Pty), domestic accounts and foreign amounts', () => {
    const xml = `<?xml version="1.0"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Acct><Id><Othr><Id>283746519/0300</Id></Othr></Id><Ccy>CZK</Ccy></Acct>
<Ntry><Amt Ccy="CZK">312.15</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><DtTm>2026-12-08T10:12:00</DtTm></BookgDt>
<AcctSvcrRef>X-1</AcctSvcrRef><NtryDtls><TxDtls><AmtDtls><InstdAmt><Amt Ccy="EUR">12.50</Amt></InstdAmt></AmtDtls>
<RltdPties><Cdtr><Nm>Bookshop Ltd</Nm></Cdtr><CdtrAcct><Id><Othr><Id>2001234567</Id></Othr></Id></CdtrAcct></RltdPties>
<RltdAgts><CdtrAgt><FinInstnId><ClrSysMmbId><MmbId>2010</MmbId></ClrSysMmbId></FinInstnId></CdtrAgt></RltdAgts>
<RmtInf><Ustrd>Order 1</Ustrd><Ustrd>and 2</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
</Stmt></BkToCstmrStmt></Document>`;
    const s = parseStatementText(xml);
    expect(s.accountNumber).toBe('283746519/0300');
    expect(s.iban).toBeNull();
    const [row] = s.rows;
    expect(row).toMatchObject({ date: '2026-12-08', counterpartyName: 'Bookshop Ltd', counterpartyAccount: '2001234567/2010', externalId: 'X-1', foreignCurrency: 'EUR', notes: 'Order 1 and 2' });
    expect(row.foreignAmount?.toFixed()).toBe('12.5');
  });

  it('keeps only the first account of a file with several accounts', () => {
    const xml = camt053Xml({
      iban: 'CZ9203000000000283746519',
      from: '2026-12-01',
      to: '2026-12-10',
      statements: [[{ date: '2026-12-02', amount: '-1.00', id: 'A' }]],
      otherAccount: { iban: 'CZ6501000000000123456789', rows: [{ date: '2026-12-03', amount: '-2.00', id: 'B' }] },
    });
    const s = parseStatementText(xml);
    expect(s.rows.map((r) => r.externalId)).toEqual(['A']);
    expect(s.skippedStatements).toBe(1);
  });

  it('decodes a declared windows-1250 XML', () => {
    const xml = CAMT_SAMPLE.replace('encoding="UTF-8"', 'encoding="windows-1250"');
    const { encoding, statement } = parseStatementFile(encodeCp1250(xml));
    expect(encoding).toBe('windows-1250');
    expect(statement.rows[0].description).toBe('Lékárna U Zlatého hada, Praha');
  });
});

describe('unknown files', () => {
  it('are rejected with a code', () => {
    const code = (text: string) => {
      try {
        parseStatementText(text);
      } catch (e) {
        expect(e).toBeInstanceOf(StatementError);
        return (e as StatementError).code;
      }
      return null;
    };
    expect(code('a;b;c\n1;2;3\n')).toBe('unknownFormat');
    expect(code('<html><body>nope</body></html>')).toBe('unknownFormat');
    expect(code('<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>')).toBe('malformed');
    expect(code('Datum zauctovani;Datum provedeni;Castka\n')).toBe('noRows');
  });

  it('decode invalid UTF-8 as Windows-1250', () => {
    expect(decodeStatement(new Uint8Array([0x9e, 0x6c, 0x75, 0x9d, 0x6f, 0x75, 0xe8, 0x6b, 0xfd])).text).toBe('žluťoučký');
  });
});

describe('xml', () => {
  it('parses prefixes, attributes, entities, CDATA and comments', () => {
    const root = parseXml('<?xml version="1.0"?><!-- c --><a:Doc xmlns:a="x"><a:B k="1 &amp; 2">x &lt; y<![CDATA[ <z> ]]></a:B><C/></a:Doc>');
    expect(root.name).toBe('Doc');
    expect(root.children.map((c) => c.name)).toEqual(['B', 'C']);
    expect(root.children[0].attributes.k).toBe('1 & 2');
    expect(textAt(root, 'B')).toBe('x < y <z>');
    expect(() => parseXml('<a><b></a>')).toThrow();
  });
});
