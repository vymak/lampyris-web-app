/*
 * ISO 20022 camt.053 (BankToCustomerStatement) XML statements, e.g. the "SEPA XML" electronic statements of ČSOB
 * internet banking (not yet verified on a real ČSOB sample). Read from the XML:
 * - Stmt/Acct/Id/IBAN (or Othr/Id) and Acct/Ccy: the statement account (target account preselection);
 * - Stmt/Bal with code CLBD: the closing booked balance;
 * - every booked Ntry: Amt + Ccy, CdtDbtInd, BookgDt/ValDt, the reference (AcctSvcrRef, else the TxDtls/Refs ids) as
 *   the external id, RltdPties Dbtr/Cdtr names and accounts (counterparty, transfers between own accounts),
 *   RmtInf/Ustrd for the description and notes. A batch entry with several TxDtls gives one row per TxDtls.
 * Several Stmt elements of the same account are merged; statements of other accounts are left out (and counted).
 * Namespace versions (camt.053.001.02 … .13) differ only in where the party name sits (Cdtr/Nm or Cdtr/Pty/Nm) and
 * in the status (Sts or Sts/Cd); both are read.
 *
 * Nothing is guessed: an entry without a readable amount, sign or booking date, a batch whose parts lack amounts or
 * do not add up, or a statement whose entries do not lead from its opening to its closing balance stops the import
 * with the entry number and the reason.
 */
import { t } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { normalizeAccount } from './accountNumbers';
import { csobCardMessage } from './csvStatements';
import { statementDate, StatementError, type ParsedStatement, type StatementRow } from './statement';
import { at, child, childrenNamed, parseXml, textAt, XmlError, type XmlElement } from './xml';

/** Whether [text] looks like a camt.053 document (by its namespace or root element). */
export function isCamt053(text: string): boolean {
  return /urn:iso:std:iso:20022:tech:xsd:camt\.053\./.test(text) || /<(\w+:)?BkToCstmrStmt[\s>]/.test(text);
}

const blank = (s: string | null | undefined) => !s || !s.trim() || s.trim().toUpperCase() === 'NOTPROVIDED';
const orNull = (s: string | null | undefined) => (blank(s) ? null : s!.trim());

function amountOf(el: XmlElement | null): { amount: Big; currency: string | null } | null {
  const raw = el?.text.trim();
  if (!raw || !/^-?\d+(\.\d+)?$/.test(raw)) return null;
  return { amount: new Big(raw), currency: el!.attributes.Ccy?.toUpperCase() ?? null };
}

function dateOf(el: XmlElement | null): string | null {
  return statementDate(textAt(el, 'Dt') ?? textAt(el, 'DtTm'));
}

/** IBAN or other id of a CashAccount, normalised; a domestic number without a bank code gets [bankCode]. */
function accountOf(acct: XmlElement | null, bankCode: string | null): string | null {
  const iban = textAt(acct, 'Id/IBAN');
  if (iban) return normalizeAccount(iban);
  const other = textAt(acct, 'Id/Othr/Id');
  return other ? normalizeAccount(other, bankCode) : null;
}

/** A party's name: Nm directly (camt.053.001.02-.07) or in Pty (.08 and later). */
function partyName(party: XmlElement | null): string | null {
  return orNull(textAt(party, 'Nm') ?? textAt(party, 'Pty/Nm'));
}

/** Czech bank code of a counterparty's agent (ClrSysMmbId/MmbId or Othr/Id with four digits). */
function agentBankCode(agent: XmlElement | null): string | null {
  for (const path of ['FinInstnId/ClrSysMmbId/MmbId', 'FinInstnId/Othr/Id']) {
    const code = textAt(agent, path);
    if (code && /^\d{4}$/.test(code)) return code;
  }
  return null;
}

/** "BOOK" for booked entries; null when the file has no status (older versions: always booked). */
function statusOf(entry: XmlElement): string | null {
  const sts = child(entry, 'Sts');
  if (!sts) return null;
  return (textAt(sts, 'Cd') ?? textAt(sts, 'Prtry') ?? sts.text.trim()).toUpperCase() || null;
}

function noteOf(parts: (string | null | undefined)[]): string | null {
  const kept = [...new Set(parts.map((p) => p?.trim()).filter((p): p is string => !!p))];
  return kept.length > 0 ? kept.join(' | ') : null;
}

interface Account {
  key: string | null;
  iban: string | null;
  currency: string | null;
}

function statementAccount(stmt: XmlElement): Account {
  const acct = child(stmt, 'Acct');
  const iban = orNull(textAt(acct, 'Id/IBAN'));
  return {
    key: accountOf(acct, agentBankCode(at(acct, 'Svcr'))),
    iban: iban ? iban.replace(/\s/g, '').toUpperCase() : null,
    currency: orNull(textAt(acct, 'Ccy'))?.toUpperCase() ?? null,
  };
}

/** The booked balance of [codes] (CLBD closing; OPBD or PRCD opening) of a statement, signed by its CdtDbtInd. */
function balanceOf(stmt: XmlElement, codes: string[]): { amount: Big; date: string | null } | null {
  for (const bal of childrenNamed(stmt, 'Bal')) {
    if (!codes.includes(textAt(bal, 'Tp/CdOrPrtry/Cd') ?? '')) continue;
    const value = amountOf(child(bal, 'Amt'));
    if (!value) continue;
    const debit = textAt(bal, 'CdtDbtInd') === 'DBIT';
    return { amount: debit ? value.amount.neg() : value.amount, date: dateOf(child(bal, 'Dt')) };
  }
  return null;
}

function rowsOfEntry(entry: XmlElement, accountCurrency: string | null, firstIndex: number, entryNumber: number): StatementRow[] {
  const entryAmount = amountOf(child(entry, 'Amt'));
  if (!entryAmount) throw StatementError.entry(entryNumber, t('web_import_camt_field', 'Amt', textAt(entry, 'Amt') ?? ''));
  const bookingDate = dateOf(child(entry, 'BookgDt')) ?? dateOf(child(entry, 'ValDt'));
  if (!bookingDate) throw StatementError.entry(entryNumber, t('web_import_camt_field', 'BookgDt', ''));
  const indicator = textAt(entry, 'CdtDbtInd');
  if (indicator !== 'DBIT' && indicator !== 'CRDT') throw StatementError.entry(entryNumber, t('web_import_camt_field', 'CdtDbtInd', indicator ?? ''));
  const valueDate = dateOf(child(entry, 'ValDt'));
  const entryDebit = indicator === 'DBIT';
  const entryRef = orNull(textAt(entry, 'AcctSvcrRef')) ?? orNull(textAt(entry, 'NtryRef'));
  const entryInfo = orNull(textAt(entry, 'AddtlNtryInf'));
  const bankCode = orNull(textAt(entry, 'BkTxCd/Prtry/Cd'));
  const details = childrenNamed(child(entry, 'NtryDtls'), 'TxDtls').concat(
    // camt.053.001.02 allows several NtryDtls with one TxDtls each.
    childrenNamed(entry, 'NtryDtls').slice(1).flatMap((d) => childrenNamed(d, 'TxDtls')),
  );
  const batch = details.length > 1;
  const parts: (XmlElement | null)[] = details.length > 0 ? details : [null];
  const rows: StatementRow[] = [];
  parts.forEach((tx, i) => {
    // A batch splits the entry amount; each TxDtls carries its own amount (TxDtls/Amt or AmtDtls/TxAmt/Amt).
    const own = batch ? (amountOf(child(tx, 'Amt')) ?? amountOf(at(tx, 'AmtDtls/TxAmt/Amt'))) : null;
    const value = own ?? entryAmount;
    if (batch && !own) throw StatementError.entry(entryNumber, t('web_import_camt_batch_amount', i + 1));
    const debit = tx && child(tx, 'CdtDbtInd') ? textAt(tx, 'CdtDbtInd') === 'DBIT' : entryDebit;
    const amount = debit ? value.amount.abs().neg() : value.amount.abs();
    const currency = value.currency ?? accountCurrency ?? 'CZK';
    const parties = child(tx, 'RltdPties');
    const agents = child(tx, 'RltdAgts');
    // The counterparty is the creditor of money going out and the debtor of money coming in.
    const side = debit ? 'Cdtr' : 'Dbtr';
    const counterpartyName = partyName(child(parties, side)) ?? partyName(child(parties, `Ultmt${side}`));
    const counterpartyAccount = accountOf(child(parties, `${side}Acct`), agentBankCode(child(agents, `${side}Agt`)));
    const unstructured = childrenNamed(child(tx, 'RmtInf'), 'Ustrd').map((u) => u.text.trim()).filter((u) => u !== '');
    const message = unstructured.length > 0 ? unstructured.join(' ') : null;
    const reference = orNull(textAt(tx, 'RmtInf/Strd/CdtrRefInf/Ref'));
    const additional = orNull(textAt(tx, 'AddtlTxInf'));
    const refs = child(tx, 'Refs');
    const txRef = orNull(textAt(refs, 'AcctSvcrRef')) ?? orNull(textAt(refs, 'TxId')) ?? orNull(textAt(refs, 'EndToEndId'));
    const externalId = batch ? (txRef ?? (entryRef ? `${entryRef}-${i + 1}` : null)) : (entryRef ?? txRef);
    // Card payments in another currency: the instructed amount in its own currency.
    const instructed = amountOf(at(tx, 'AmtDtls/InstdAmt/Amt'));
    // ČSOB writes the place and the day of a card payment only into a text.
    const card = csobCardMessage(message, currency) ?? csobCardMessage(additional, currency);
    const foreign = instructed && instructed.currency && instructed.currency !== currency ? instructed : (card?.foreign ?? null);
    const description = card?.merchant ?? counterpartyName ?? message ?? additional ?? entryInfo ?? t('web_import_default_description');
    rows.push({
      index: firstIndex + rows.length,
      date: bookingDate,
      valueDate: card?.valueDate ?? valueDate ?? bookingDate,
      amount,
      currency,
      counterpartyAccount,
      counterpartyName,
      description,
      operation: entryInfo ?? bankCode,
      bankCategory: null,
      externalId,
      foreignAmount: foreign ? foreign.amount.abs() : null,
      foreignCurrency: foreign ? foreign.currency : null,
      notes: noteOf([
        entryInfo ?? bankCode,
        reference,
        message !== description ? message : null,
        additional !== description ? additional : null,
        orNull(textAt(refs, 'EndToEndId')) && orNull(textAt(refs, 'EndToEndId')) !== externalId ? `E2E:${textAt(refs, 'EndToEndId')}` : null,
      ]),
    });
  });
  if (batch) {
    const entrySigned = entryDebit ? entryAmount.amount.abs().neg() : entryAmount.amount.abs();
    const total = rows.reduce((sum, r) => sum.plus(r.amount), new Big(0));
    if (!total.eq(entrySigned)) throw StatementError.entry(entryNumber, t('web_import_camt_batch_total', total.toFixed(2), entrySigned.toFixed(2)));
  }
  return rows;
}

export function parseCamt053(text: string): ParsedStatement {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (e) {
    throw new StatementError('malformed', e instanceof XmlError ? e.message : String(e));
  }
  const body = root.name === 'BkToCstmrStmt' ? root : child(root, 'BkToCstmrStmt');
  const statements = childrenNamed(body, 'Stmt');
  if (!body || statements.length === 0) throw new StatementError('unknownFormat');

  const first = statementAccount(statements[0]);
  const sameAccount = (a: Account) => (a.key ?? a.iban) === (first.key ?? first.iban);
  const rows: StatementRow[] = [];
  let skippedStatements = 0;
  let skippedPending = 0;
  let entryNumber = 0;
  let closing: { amount: Big; date: string | null } | null = null;
  const periodStarts: string[] = [];
  const periodEnds: string[] = [];
  for (const stmt of statements) {
    if (!sameAccount(statementAccount(stmt))) {
      skippedStatements++;
      continue;
    }
    const from = statementDate(textAt(stmt, 'FrToDt/FrDtTm'));
    const to = statementDate(textAt(stmt, 'FrToDt/ToDtTm'));
    if (from) periodStarts.push(from);
    if (to) periodEnds.push(to);
    const balance = balanceOf(stmt, ['CLBD']);
    if (balance && (!closing || (balance.date ?? '') >= (closing.date ?? ''))) closing = balance;
    const opening = balanceOf(stmt, ['OPBD', 'PRCD']);
    let booked = new Big(0);
    for (const entry of childrenNamed(stmt, 'Ntry')) {
      entryNumber++;
      const status = statusOf(entry);
      if (status && status !== 'BOOK') {
        skippedPending++;
        continue;
      }
      const entryRows = rowsOfEntry(entry, first.currency, rows.length, entryNumber);
      for (const r of entryRows) booked = booked.plus(r.amount);
      rows.push(...entryRows);
    }
    // Opening balance + booked entries must give the closing balance (catches a misread sign or amount).
    if (opening && balance && !opening.amount.plus(booked).eq(balance.amount)) {
      throw StatementError.entry(entryNumber, t('web_import_camt_balance', opening.amount.toFixed(2), booked.toFixed(2), balance.amount.toFixed(2)));
    }
  }
  if (rows.length === 0) throw new StatementError('noRows');
  const dates = rows.map((r) => r.date).sort();
  return {
    format: 'CAMT053',
    accountNumber: first.key,
    iban: first.iban,
    currency: first.currency ?? rows[0].currency,
    start: periodStarts.sort()[0] ?? dates[0],
    end: periodEnds.sort()[periodEnds.length - 1] ?? dates[dates.length - 1],
    closingBalance: closing?.amount ?? null,
    rows,
    skippedStatements,
    skippedPending,
  };
}
