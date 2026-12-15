/*
 * Checks REAL statement files (private, never committed): LAMPYRIS_STATEMENTS=<file or folder> npx vitest run
 * src/screens/import/realStatements.test.ts. Every file must parse (the parsers already check balances and
 * turnovers), and every row must look sane. Only counts are printed, never names, accounts or amounts.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { parseStatementFile } from './parseStatement';

const target = process.env.LAMPYRIS_STATEMENTS;

function files(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((f) => /\.(csv|xml|gpc|txt)$/i.test(f))
    .map((f) => join(path, f));
}

/** Mod-11 check of a Czech account ("[prefix-]number/bank"): real numbers always pass, a misread field rarely does. */
function czechChecksumOk(account: string): boolean | null {
  const m = /^(?:(\d{1,6})-)?(\d{2,10})\/\d{4}$/.exec(account);
  if (!m) return null;
  const ok = (digits: string, weights: number[]) => {
    const padded = digits.padStart(weights.length, '0');
    return [...padded].reduce((sum, d, i) => sum + Number(d) * weights[i], 0) % 11 === 0;
  };
  return ok(m[1] ?? '0', [10, 5, 8, 4, 2, 1]) && ok(m[2], [6, 3, 7, 9, 10, 5, 8, 4, 2, 1]);
}

describe.skipIf(!target)('real statements (private files)', () => {
  beforeAll(() => setLanguageForTests('cs'));

  for (const file of target ? files(target) : []) {
    it(`parses ${file.split(/[\\/]/).pop()!.replace(/\d/g, '#')}`, () => {
      const { statement: s, encoding } = parseStatementFile(new Uint8Array(readFileSync(file)));
      const ids = s.rows.map((r) => r.externalId);
      const accounts = s.rows.map((r) => r.counterpartyAccount).filter((a): a is string => !!a);
      const checks = accounts.map(czechChecksumOk).filter((x) => x !== null);
      const summary = {
        format: s.format,
        encoding,
        rows: s.rows.length,
        debits: s.rows.filter((r) => r.amount.lt(0)).length,
        credits: s.rows.filter((r) => r.amount.gt(0)).length,
        withExternalId: ids.filter(Boolean).length,
        distinctExternalIds: new Set(ids.filter(Boolean)).size,
        withCounterpartyAccount: accounts.length,
        czechAccountsChecksumOk: `${checks.filter(Boolean).length}/${checks.length}`,
        withCounterpartyName: s.rows.filter((r) => r.counterpartyName).length,
        withNotes: s.rows.filter((r) => r.notes).length,
        valueDateDiffers: s.rows.filter((r) => r.valueDate !== r.date).length,
        ownAccountChecksumOk: s.accountNumber ? czechChecksumOk(`${s.accountNumber}/0000`) : null,
        closingBalanceKnown: s.closingBalance !== null,
      };
      console.log(JSON.stringify(summary));
      expect(s.rows.length).toBeGreaterThan(0);
      expect(s.rows.every((r) => r.description.trim() !== '' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && !r.amount.eq(0))).toBe(true);
      expect(new Set(ids.filter(Boolean)).size).toBe(ids.filter(Boolean).length);
      expect(checks.every(Boolean)).toBe(true);
    });
  }
});
