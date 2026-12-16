/* Categories and budgets for imported rows: what is sent and which answers are used. */
import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { Big } from '@/lib/decimal';
import { FakeCipher, FakeGemini, MemoryStore, configured, jsonOf, keyOnlyInHeader, testRepository } from './__fixtures__/support';

const answer = (transactions: object[]) => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ transactions }) }] }, finishReason: 'STOP' }] });
const tx = (id: string, description: string, type = 'withdrawal') => ({ id, description, counterparty: null, amount: new Big('-294'), type });

let gemini: FakeGemini;
let store: MemoryStore;
beforeEach(() => {
  setLanguageForTests('cs');
  gemini = new FakeGemini();
  store = new MemoryStore();
  configured(store);
});
const repository = () => testRepository(gemini, store, new FakeCipher());

describe('suggestCategories', () => {
  it('sends masked rows with local ids and uses only the user\'s own names', async () => {
    gemini.enqueue(
      answer([
        { id: 1, category: 'restaurace', budget: 'Jídlo' },
        { id: 2, category: 'Vymyšlená', budget: '—' },
        { id: 3, category: 'Mzda', budget: 'Jídlo' },
        { id: 1, category: 'Auto', budget: '—' },
        { id: 9, category: 'Auto', budget: '—' },
      ]),
    );
    const result = await repository().suggestCategories(
      [tx('mail/0#0', 'McDonalds 20300102 Praha 9 CZ'), tx('mail/0#1', 'Platba na 2801234567/2010'), tx('mail/1#0', 'Výplata', 'deposit')],
      ['Restaurace', 'Auto', 'Mzda'],
      ['Jídlo'],
    );
    expect(result).toEqual([
      { id: 'mail/0#0', category: 'Restaurace', budget: 'Jídlo' },
      { id: 'mail/1#0', category: 'Mzda', budget: null }, // no budget for income
    ]);
    const request = gemini.take();
    expect(keyOnlyInHeader(request)).toBe(true);
    for (const secret of ['2801234567', 'mail/0']) expect(request.bodyText).not.toContain(secret);
    const item = jsonOf(request).generationConfig.responseJsonSchema.properties.transactions.items;
    expect(item.properties.category.enum).toEqual(['Restaurace', 'Auto', 'Mzda', '—']);
    expect(item.required).toEqual(['id', 'category', 'budget']);
  });

  it('asks nothing without names to choose from', async () => {
    expect(await repository().suggestCategories([tx('1', 'Albert')], [], [])).toEqual([]);
    expect(gemini.count).toBe(0);
  });
});
