/* Card payments of other banks: the AI request, the check of its answer and the statement made from it. */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeCipher, FakeGemini, MemoryStore, configured, jsonOf, keyOnlyInHeader, rejection, testRepository } from '@/data/ai/__fixtures__/support';
import { AiError } from '@/domain/ai';
import { setLanguageForTests } from '@/i18n/i18n';
import { accountInText, statementsOfPayments } from './aiCardMail';

const MAIL = 'Platba kartou 1 234,50 Kč, Papírnictví Kos, 14.12.2026 v 9:05. Platba kartou 12.50 EUR (309,38 Kč) Cafe Wien. Účet 2801234567/2010, dotazy info@banka.test.';
const payment = (over: object) => ({ amount: 1234.5, currency: 'CZK', account_amount: null, account_currency: null, date: '2026-12-14', time: '09:05', merchant: 'Papírnictví Kos', ...over });
const answer = (payments: object[]) => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ payments }) }] }, finishReason: 'STOP' }] });

let gemini: FakeGemini;
let store: MemoryStore;
beforeEach(() => {
  setLanguageForTests('cs');
  gemini = new FakeGemini();
  store = new MemoryStore();
  configured(store);
});
const read = () => testRepository(gemini, store, new FakeCipher()).readMailPayments(MAIL);

describe('readMailPayments', () => {
  it('masks the account and the address, and makes every payment a row', async () => {
    gemini.enqueue(answer([payment({}), payment({ amount: 12.5, currency: 'EUR', account_amount: 309.38, account_currency: 'CZK', date: null, time: null, merchant: 'Cafe Wien' })]));
    const payments = await read();
    const request = gemini.take();
    expect(keyOnlyInHeader(request)).toBe(true);
    expect(request.bodyText).not.toContain('2801234567');
    expect(request.bodyText).not.toContain('info@banka.test');
    expect(jsonOf(request).store).toBe(false);

    const [s, ...rest] = statementsOfPayments(payments, MAIL, '2026-12-15T10:20:00');
    expect(rest).toEqual([]);
    expect([s.format, s.accountNumber, s.currency, s.start, s.end]).toEqual(['AI_CARD_MAIL', '2801234567/2010', 'CZK', '2026-12-14', '2026-12-15']);
    expect(s.rows.map((r) => [r.amount.toString(), r.description, r.cardStamp, r.foreignAmount?.toString() ?? null, r.foreignCurrency])).toEqual([
      ['-1234.5', 'Papírnictví Kos', '14.12.2026 09:05:00', null, null],
      ['-309.38', 'Cafe Wien', '15.12.2026 10:20:00', '12.5', 'EUR'],
    ]);
  });

  it('refuses an amount that is not in the e-mail', async () => {
    gemini.enqueue(answer([payment({}), payment({ amount: 999 })]));
    const error = await rejection(read());
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).kind).toBe('unreadable');
  });

  it('returns nothing when there is no payment', async () => {
    gemini.enqueue(answer([]));
    expect(await read()).toEqual([]);
  });
});

describe('accountInText', () => {
  it('takes the account only when there is exactly one', () => {
    expect(accountInText(MAIL)).toBe('2801234567/2010');
    expect(accountInText('CZ11 2010 0000 0028 0123 4567, období 12/2026')).toBe('2801234567/2010');
    expect(accountInText('z 2801234567/2010 na 19-2000145399/0800')).toBeNull();
    expect(accountInText('nic')).toBeNull();
  });
});
