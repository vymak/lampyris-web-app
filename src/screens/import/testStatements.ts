/*
 * Anonymised sample statements for the tests (vitest and the Playwright specs), written from the formats the
 * parsers expect: KB+ CSV, ČSOB CSV, ISO 20022 camt.053.001.08 XML and GPC (ABO). Every name, account number and id is made up.
 * Dependency-free on purpose (e2e imports it with a relative path).
 */

export interface SampleRow {
  /** Booking date "YYYY-MM-DD". */
  date: string;
  /** Value/transaction date "YYYY-MM-DD" (defaults to [date]). */
  valueDate?: string;
  /** Signed decimal with a dot: "-459.90". */
  amount: string;
  /** Counterparty account "number" (KB+: "number/bank" in one column; ČSOB: number and bank split). */
  counterpartyAccount?: string;
  counterpartyName?: string;
  message?: string;
  /** The bank's transaction id. */
  id: string;
  operation?: string;
  vs?: string;
  /** Original amount and currency of a foreign card payment (positive amount). */
  foreign?: { amount: string; currency: string };
  /** ČSOB: card payment place (written into the message as the bank does). */
  place?: string;
}

const cz = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const czAmount = (amount: string) => amount.replace('.', ',');

/** A KB+ CSV export (no diacritics in the headers, like the bank's file). */
export function kbCsv(o: { account: string; iban: string; from: string; to: string; rows: SampleRow[] }): string {
  const lines = [
    `Cislo uctu;${o.account}`,
    `IBAN;${o.iban}`,
    'Mena;CZK',
    `Vypis od;${cz(o.from)}`,
    `Vypis do;${cz(o.to)}`,
    '',
    'Datum zauctovani;Datum provedeni;Protistrana;Nazev protiuctu;Castka;Originalni castka;Originalni mena;Mena;VS;KS;SS;Identifikace transakce;Typ transakce;Popis pro me;Zprava pro prijemce',
  ];
  for (const r of o.rows) {
    lines.push(
      [
        cz(r.date),
        cz(r.valueDate ?? r.date),
        r.counterpartyAccount ?? '',
        r.counterpartyName ? `"${r.counterpartyName}"` : '',
        czAmount(r.amount),
        r.foreign ? czAmount(r.foreign.amount) : czAmount(r.amount),
        r.foreign?.currency ?? 'CZK',
        'CZK',
        r.vs ?? '',
        '',
        '',
        r.id,
        r.operation ?? '',
        '',
        r.message ? `"${r.message.replaceAll('"', '""')}"` : '',
      ].join(';'),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

/** A ČSOB CSV export (headers with diacritics, the own account in every row). */
export function csobCsv(o: { account: string; rows: SampleRow[] }): string {
  const lines = [
    'číslo účtu;datum zaúčtování;částka;měna;zůstatek;číslo protiúčtu;kód banky protiúčtu;jméno protistrany;' +
      'označení operace;název trvalého příkazu;vlastní poznámka;zpráva;variabilní symbol;konstantní symbol;' +
      'specifický symbol;kategorie;ID transakce;původní transakce',
  ];
  for (const r of o.rows) {
    const [number, bank] = (r.counterpartyAccount ?? '').split('/');
    const card = r.place ? `Místo: ${r.place}, Částka: ${czAmount(r.amount.replace('-', ''))} CZK ${cz(r.valueDate ?? r.date)}` : null;
    lines.push(
      [
        o.account,
        cz(r.date),
        czAmount(r.amount),
        'CZK',
        '',
        number ?? '',
        bank ?? '',
        r.counterpartyName ?? '',
        r.operation ?? '',
        '',
        '',
        card ?? r.message ?? '',
        r.vs ?? '',
        '',
        '',
        r.place ? 'Nákupy' : '',
        r.id,
        r.foreign ? `${czAmount(r.foreign.amount)} ${r.foreign.currency}` : '',
      ].join(';'),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

const xmlEscape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** IBAN or a domestic "number/bank" as a camt.053 account (Othr/Id for domestic numbers). */
function camtAccount(account: string): string {
  return /^[A-Z]{2}\d{2}/.test(account) ? `<Id><IBAN>${account}</IBAN></Id>` : `<Id><Othr><Id>${account}</Id></Othr></Id>`;
}

function camtTx(r: SampleRow, debit: boolean, withAmount: boolean): string {
  const side = debit ? 'Cdtr' : 'Dbtr';
  const amount = r.amount.replace('-', '');
  return [
    '<TxDtls>',
    `<Refs><AcctSvcrRef>${r.id}</AcctSvcrRef><EndToEndId>${r.vs ? `VS${r.vs}` : 'NOTPROVIDED'}</EndToEndId></Refs>`,
    withAmount ? `<Amt Ccy="CZK">${amount}</Amt><CdtDbtInd>${debit ? 'DBIT' : 'CRDT'}</CdtDbtInd>` : '',
    r.foreign ? `<AmtDtls><InstdAmt><Amt Ccy="${r.foreign.currency}">${r.foreign.amount}</Amt></InstdAmt></AmtDtls>` : '',
    r.counterpartyName || r.counterpartyAccount
      ? `<RltdPties>${r.counterpartyName ? `<${side}><Pty><Nm>${xmlEscape(r.counterpartyName)}</Nm></Pty></${side}>` : ''}` +
        `${r.counterpartyAccount ? `<${side}Acct>${camtAccount(r.counterpartyAccount)}</${side}Acct>` : ''}</RltdPties>`
      : '',
    r.message ? `<RmtInf><Ustrd>${xmlEscape(r.message)}</Ustrd></RmtInf>` : '',
    '</TxDtls>',
  ].join('');
}

/**
 * A camt.053.001.08 statement (several Stmt elements when [statements] has more than one row list). [batch] rows
 * are booked as ONE entry with several TxDtls (a collective payment).
 */
export function camt053Xml(o: {
  iban: string;
  from: string;
  to: string;
  statements: SampleRow[][];
  batch?: { id: string; date: string; rows: SampleRow[] };
  pending?: SampleRow[];
  /** Opening booked balance (OPBD) of the first statement. */
  opening?: string;
  closing?: string;
  otherAccount?: { iban: string; rows: SampleRow[] };
}): string {
  const entry = (r: SampleRow, status = 'BOOK') => {
    const debit = r.amount.startsWith('-');
    return [
      '<Ntry>',
      `<Amt Ccy="CZK">${r.amount.replace('-', '')}</Amt><CdtDbtInd>${debit ? 'DBIT' : 'CRDT'}</CdtDbtInd>`,
      `<Sts><Cd>${status}</Cd></Sts>`,
      `<BookgDt><Dt>${r.date}</Dt></BookgDt><ValDt><Dt>${r.valueDate ?? r.date}</Dt></ValDt>`,
      `<AcctSvcrRef>${r.id}</AcctSvcrRef>`,
      '<BkTxCd><Prtry><Cd>10000107000</Cd><Issr>CBA</Issr></Prtry></BkTxCd>',
      r.operation ? `<AddtlNtryInf>${xmlEscape(r.operation)}</AddtlNtryInf>` : '',
      `<NtryDtls>${camtTx(r, debit, false)}</NtryDtls>`,
      '</Ntry>',
    ].join('');
  };
  const stmt = (n: number, iban: string, rows: SampleRow[], extra = '') =>
    [
      '<Stmt>',
      `<Id>STMT-${n}</Id><ElctrncSeqNb>${n}</ElctrncSeqNb><CreDtTm>${o.to}T23:00:00+01:00</CreDtTm>`,
      `<FrToDt><FrDtTm>${o.from}T00:00:00+01:00</FrDtTm><ToDtTm>${o.to}T23:59:59+01:00</ToDtTm></FrToDt>`,
      `<Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>CZK</Ccy><Ownr><Nm>JAN NOVAK</Nm></Ownr>`,
      '<Svcr><FinInstnId><BICFI>CEKOCZPP</BICFI></FinInstnId></Svcr></Acct>',
      n === 1 && o.opening
        ? `<Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="CZK">${o.opening}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${o.from}</Dt></Dt></Bal>`
        : '',
      n === 1 && o.closing
        ? `<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="CZK">${o.closing}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${o.to}</Dt></Dt></Bal>`
        : '',
      rows.map((r) => entry(r)).join(''),
      extra,
      '</Stmt>',
    ].join('');
  const batch = o.batch
    ? (() => {
        const total = o.batch.rows.reduce((sum, r) => sum + Math.round(Number(r.amount.replace('-', '')) * 100), 0) / 100;
        return [
          '<Ntry>',
          `<Amt Ccy="CZK">${total.toFixed(2)}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>`,
          `<BookgDt><Dt>${o.batch.date}</Dt></BookgDt><ValDt><Dt>${o.batch.date}</Dt></ValDt>`,
          `<AcctSvcrRef>${o.batch.id}</AcctSvcrRef><AddtlNtryInf>Hromadná platba</AddtlNtryInf>`,
          `<NtryDtls><Btch><NbOfTxs>${o.batch.rows.length}</NbOfTxs></Btch>${o.batch.rows.map((r) => camtTx(r, true, true)).join('')}</NtryDtls>`,
          '</Ntry>',
        ].join('');
      })()
    : '';
  const pending = (o.pending ?? []).map((r) => entry(r, 'PDNG')).join('');
  const statements = o.statements.map((rows, i) => stmt(i + 1, o.iban, rows, i === 0 ? batch + pending : ''));
  if (o.otherAccount) statements.push(stmt(o.statements.length + 1, o.otherAccount.iban, o.otherAccount.rows));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    '<BkToCstmrStmt>',
    `<GrpHdr><MsgId>MSG-${o.to}</MsgId><CreDtTm>${o.to}T23:00:00+01:00</CreDtTm></GrpHdr>`,
    ...statements,
    '</BkToCstmrStmt>',
    '</Document>',
  ].join('\n');
}

const CP1250: Record<string, number> = {
  Š: 0x8a, Ť: 0x8d, Ž: 0x8e, š: 0x9a, ť: 0x9d, ž: 0x9e, Á: 0xc1, Č: 0xc8, É: 0xc9, Ě: 0xcc, Í: 0xcd, Ď: 0xcf, Ň: 0xd2,
  Ó: 0xd3, Ř: 0xd8, Ů: 0xd9, Ú: 0xda, Ý: 0xdd, á: 0xe1, č: 0xe8, é: 0xe9, ě: 0xec, í: 0xed, ď: 0xef, ň: 0xf2, ó: 0xf3,
  ř: 0xf8, ů: 0xf9, ú: 0xfa, ý: 0xfd, '–': 0x96,
};

/** [text] in Windows-1250 (ASCII and the Czech letters; anything else becomes "?"). */
export function encodeCp1250(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    out.push(code < 0x80 ? code : (CP1250[ch] ?? 0x3f));
  }
  return Uint8Array.from(out);
}

export const encodeUtf8 = (text: string) => new TextEncoder().encode(text);

// ---- Fixed samples for the unit tests ----

/** KB+ statement of account 123456789/0100 (KB+ writes it without the bank code). */
export const KB_SAMPLE = kbCsv({
  account: '123456789',
  iban: 'CZ6501000000000123456789',
  from: '2026-12-01',
  to: '2026-12-10',
  rows: [
    { date: '2026-12-02', valueDate: '2026-12-01', amount: '-459.90', id: 'KB-0001', operation: 'Platba kartou', message: 'ROHLIK.CZ PRAHA' },
    { date: '2026-12-03', amount: '45210.00', counterpartyAccount: '19-2000145399/0800', counterpartyName: 'ACME SERVIS S.R.O.', id: 'KB-0002', operation: 'Příchozí úhrada', vs: '202611', message: 'Mzda 11/2026' },
    { date: '2026-12-05', amount: '-5000.00', counterpartyAccount: '283746519/0300', counterpartyName: 'NOVAK JAN', id: 'KB-0003', operation: 'Odchozí úhrada', message: 'Na spoření' },
    { date: '2026-12-08', valueDate: '2026-12-07', amount: '-312.15', id: 'KB-0004', operation: 'Platba kartou', message: 'BOOKSHOP; "LONDON"', foreign: { amount: '12.50', currency: 'EUR' } },
  ],
});

/** ČSOB statement of account 283746519/0300. */
export const CSOB_SAMPLE = csobCsv({
  account: '283746519/0300',
  rows: [
    { date: '2026-12-02', valueDate: '2026-12-01', amount: '-1249.00', id: 'CSOB-9001', operation: 'Platba kartou', place: 'Lékárna U Zlatého hada' },
    { date: '2026-12-05', amount: '5000.00', counterpartyAccount: '123456789/0100', counterpartyName: 'NOVAK JAN', id: 'CSOB-9002', operation: 'Příchozí úhrada', message: 'Na spoření' },
    { date: '2026-12-09', amount: '-899.00', counterpartyAccount: '2001234567/2010', counterpartyName: 'Elektrárna Sever a.s.', id: 'CSOB-9003', operation: 'Trvalý příkaz', vs: '7788990011' },
  ],
});

/** camt.053 of the same ČSOB account (IBAN of 283746519/0300) with two Stmt elements, a batch and a pending entry. */
export const CAMT_SAMPLE = camt053Xml({
  iban: 'CZ9203000000000283746519',
  from: '2026-12-01',
  to: '2026-12-10',
  opening: '35161.55',
  closing: '38412.55',
  statements: [
    [
      { date: '2026-12-02', valueDate: '2026-12-01', amount: '-1249.00', id: '261202-0001', operation: 'Platba kartou', message: 'Lékárna U Zlatého hada, Praha' },
      { date: '2026-12-05', amount: '5000.00', counterpartyAccount: 'CZ6501000000000123456789', counterpartyName: 'NOVAK JAN', id: '261205-0002', operation: 'Příchozí úhrada', message: 'Na spoření' },
    ],
    [{ date: '2026-12-09', amount: '-899.00', counterpartyAccount: '2001234567/2010', counterpartyName: 'Elektrárna Sever a.s.', id: '261209-0003', operation: 'Trvalý příkaz', vs: '7788990011' }],
  ],
  batch: {
    id: '261207-0004',
    date: '2026-12-07',
    rows: [
      { date: '2026-12-07', amount: '-150.00', counterpartyAccount: 'CZ5508000000001234567890', counterpartyName: 'Spolek Sokol & spol.', id: '261207-0004-A', message: 'Příspěvek <prosinec>' },
      { date: '2026-12-07', amount: '-350.00', counterpartyAccount: 'CZ5508000000001234567890', counterpartyName: 'Spolek Sokol & spol.', id: '261207-0004-B', message: 'Členské' },
    ],
  },
  pending: [{ date: '2026-12-10', amount: '-99.00', id: '261210-0005', operation: 'Platba kartou', message: 'KAVARNA' }],
});

// ---- GPC (ABO) ----

export interface GpcItem {
  /** Booking date "YYYY-MM-DD". */
  date: string;
  valueDate?: string;
  /** Signed decimal: "-459.90" out, "120.00" in. */
  amount: string;
  /** "[prefix-]number/bank" of the other party. */
  counterAccount?: string;
  document: string;
  /** At most 20 characters (longer is cut). */
  name?: string;
  vs?: string;
  ks?: string;
  ss?: string;
  /** A reversal (accounting code 4 for money back, 5 for money taken back). */
  reversal?: boolean;
  /** Texts of 078/079 records (up to four, 35 characters each). */
  texts?: string[];
  /** A 076 record (extended ABO as ČSOB writes it): the bank's transaction id, a short operation text, the type. */
  extended?: { bankId: string; operationShort?: string; paymentType: string };
}

export interface GpcStatement {
  number: number;
  /** Statement date "YYYY-MM-DD". */
  date: string;
  /** Old balance, e.g. "1000.00". */
  opening: string;
  items: GpcItem[];
  /** Overrides the computed new balance (to test the balance check). */
  closing?: string;
}

const pad0 = (value: string | number, width: number) => String(value).padStart(width, '0').slice(-width);
const padText = (value: string, width: number) => value.slice(0, width).padEnd(width, ' ');
const hundredths = (amount: string) => Math.round(Math.abs(Number(amount)) * 100);
const ddmmyy = (iso: string) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(2, 4)}`;
const signed = (amount: number) => `${pad0(Math.abs(amount), 14)}${amount < 0 ? '-' : '+'}`;
/** Turnovers: ČSOB writes "0" as the sign of a positive turnover. */
const turnover = (amount: number) => `${pad0(Math.abs(amount), 14)}0`;

/** "prefix-number" or "number" (an optional "/bank" is dropped) as the 16 digits of GPC. */
function gpcAccount(account: string): string {
  const [main] = account.split('/');
  const [prefix, number] = main.includes('-') ? main.split('-') : ['0', main];
  return `${pad0(prefix, 6)}${pad0(number, 10)}`;
}

/** A GPC file (lines of exactly 128 characters, CRLF) with one 074 header per statement. */
export function gpcFile(o: { account: string; name: string; statements: GpcStatement[] }): string {
  const own = gpcAccount(o.account);
  const lines: string[] = [];
  for (const st of o.statements) {
    const opening = Math.round(Number(st.opening) * 100);
    const items = st.items.map((i) => (i.amount.startsWith('-') ? -1 : 1) * hundredths(i.amount));
    const debit = items.filter((x) => x < 0).reduce((a, b) => a - b, 0);
    const credit = items.filter((x) => x > 0).reduce((a, b) => a + b, 0);
    const closing = st.closing !== undefined ? Math.round(Number(st.closing) * 100) : opening + credit - debit;
    lines.push(
      `074${own}${padText(o.name, 20)}${ddmmyy(st.date)}${signed(opening)}${signed(closing)}${turnover(debit)}${turnover(credit)}` +
        `${pad0(st.number, 3)}${ddmmyy(st.date)}${' '.repeat(14)}`,
    );
    for (const i of st.items) {
      const out = i.amount.startsWith('-');
      const code = out ? (i.reversal ? '5' : '1') : i.reversal ? '4' : '2';
      const bank = i.counterAccount?.split('/')[1] ?? '0000';
      lines.push(
        `075${own}${i.counterAccount ? gpcAccount(i.counterAccount) : '0'.repeat(16)}${pad0(i.document, 13)}${pad0(hundredths(i.amount), 12)}${code}` +
          `${pad0(i.vs ?? '0', 10)}00${pad0(bank, 4)}${pad0(i.ks ?? '0', 4)}${pad0(i.ss ?? '0', 10)}${ddmmyy(i.valueDate ?? i.date)}` +
          `${padText(i.name ?? '', 20)}00203${ddmmyy(i.date)}`,
      );
      if (i.extended) {
        const e = i.extended;
        lines.push(`076${padText(e.bankId, 26)}${ddmmyy(i.date)}${padText(e.operationShort ?? '', 35)}${padText(e.paymentType, 35)}`.padEnd(128, ' '));
      }
      const texts = i.texts ?? [];
      for (let k = 0; k < texts.length; k += 2) {
        lines.push(`${k < 2 ? '078' : '079'}${padText(texts[k], 35)}${padText(texts[k + 1] ?? '', 35)}`.padEnd(128, ' '));
      }
    }
  }
  return lines.join('\r\n') + '\r\n';
}

/** GPC statements of the ČSOB account 283746519/0300 (two statements, a reversal, additional texts). */
export const GPC_SAMPLE = gpcFile({
  account: '283746519',
  name: 'NOVAK JAN',
  statements: [
    {
      number: 41,
      date: '2026-12-05',
      opening: '35161.55',
      items: [
        { date: '2026-12-02', valueDate: '2026-12-01', amount: '-1249.00', document: '1001', name: 'Lékárna U Zlatého hada', texts: ['Platba kartou 01.12.2026'] },
        { date: '2026-12-05', amount: '5000.00', counterAccount: '123456789/0100', document: '1002', name: 'NOVAK JAN', vs: '202612', texts: ['Na spoření'] },
        { date: '2026-12-05', amount: '120.00', document: '1004', name: 'E-SHOP DOMOV', reversal: true, texts: ['Vrácení platby', 'obj. 55821'] },
      ],
    },
    {
      number: 42,
      date: '2026-12-10',
      opening: '39032.55',
      items: [
        { date: '2026-12-09', amount: '-899.00', counterAccount: '2001234567/2010', document: '1003', name: 'Elektrárna Sever a.s.', vs: '7788990011', ks: '308' },
        { date: '2026-12-10', amount: '-50.00', document: '1005', name: 'POPLATEK VEDENI' },
        { date: '2026-12-10', amount: '-10.00', document: '1005', name: 'POPLATEK SMS' },
      ],
    },
  ],
});

/**
 * The structure of a real ČSOB GPC export (extended ABO, checked in 2026-12), with invented data: every item has a
 * 076 record; outgoing instant payments carry the payee's name, standing orders and a QR payment only the cut payment
 * type in the name field (their text is in 078); incoming payments have a 078 message. Accounts pass the mod-11 check.
 */
export const GPC_CSOB_EXTENDED_SAMPLE = gpcFile({
  account: '283746004',
  name: 'Ing. Jan Novák',
  statements: [
    {
      number: 23,
      date: '2026-11-30',
      opening: '12500.00',
      items: [
        {
          date: '2026-11-03', amount: '-2000.00', counterAccount: '1234567004/0300', document: '1', name: 'Jan Novák',
          extended: { bankId: '31000000000000000000000101', operationShort: 'ODCHOZÍ IP', paymentType: 'Odchozí úhrada okamžitá' },
        },
        {
          date: '2026-11-05', amount: '18150.00', counterAccount: '19-2400111008/0800', document: '2', name: 'PIXELMILL S.R.O.', vs: '202611',
          extended: { bankId: 'SCa1b2c3d4e5f6a7b8c9d0e1f2', operationShort: 'Příkaz k úhradě z 2400111008', paymentType: 'Příchozí úhrada' },
          texts: ['Faktura 202611'],
        },
        {
          date: '2026-11-12', amount: '-349.00', counterAccount: '7700444018/2010', document: '3', name: 'Odchozí úhrada okamžitá', vs: '88001',
          extended: { bankId: '31000000000000000000000103', operationShort: 'ODCHOZÍ IP', paymentType: 'Odchozí úhrada okamžitá' },
          texts: ['QR'],
        },
        {
          date: '2026-11-20', amount: '-4759.00', counterAccount: '3300222004/0710', document: '4', name: 'Trvalý příkaz elektronicky', vs: '7701015555', ks: '558',
          extended: { bankId: '4400000000000000SBBIZA4711', paymentType: 'Trvalý příkaz elektronicky' },
          texts: ['POJISTNE - NOVAK'],
        },
        {
          date: '2026-11-20', amount: '-3143.00', counterAccount: '5500333007/0100', document: '5', name: 'Trvalý příkaz elektronicky', vs: '7701015555',
          extended: { bankId: '4400000000000000SBBS123456', paymentType: 'Trvalý příkaz elektronicky' },
          texts: ['ZDRAVOTNI - NOVAK JAN'],
        },
        {
          date: '2026-11-27', amount: '1200.00', counterAccount: '19-8800555000/0600', document: '6', name: 'KRATOCHVILOVA ANNA', vs: '202612',
          extended: { bankId: '31000000000000000000000106', operationShort: 'PŘÍCHOZÍ IP', paymentType: 'Příchozí úhrada okamžitá' },
          texts: ['Faktura 202612'],
        },
      ],
    },
  ],
});
