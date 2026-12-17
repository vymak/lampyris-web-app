/*
 * Port of the Android TextFeaturesLogicTest and BilingualTextFeaturesTest (without the UI's RuleSuggestionLogic): names,
 * dates in both languages, amounts, validation, masking, rule grounding, and English prompts and messages.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { AiError, type RuleCandidate, type TransactionParseContext } from '@/domain/ai';
import { Big } from '@/lib/decimal';
import { setLanguageForTests } from '@/i18n/i18n';
import { aiFormat } from './aiFormat';
import { receiptSystemPrompt, receiptUserPrompt, smokeTestPrompt } from './geminiRequests';
import { parseJsonKeepingNumbers, JsonNumber } from './json';
import { NameChoices, ReceiptCategories } from './nameChoices';
import { receiptNotes, receiptTexts } from './receiptParser';
import { calendar, dayName, resolveDate } from './relativeDates';
import { RuleBatch, SET_CATEGORY, isUsableTriggerValue, privacyMask, ruleMatches, ruleRowJson, ruleSuggestionSystemPrompt } from './ruleSuggestions';
import {
  TextEntryLists, amountOrNull, sentenceAmounts, sentenceTexts, toParsedTransaction, transactionTextRequest, transactionTextSchema,
  transactionTextSystemPrompt, transactionTextUserPrompt,
} from './transactionText';
import { NBSP } from './__fixtures__/support';

const TODAY = '2026-12-10'; // Thursday
const json = (text: string) => parseJsonKeepingNumbers(text) as Record<string, unknown>;
const plain = (values: Big[]) => values.map((v) => v.toFixed());

beforeEach(() => setLanguageForTests('cs'));

function english<T>(block: () => T): T {
  setLanguageForTests('en');
  try {
    return block();
  } finally {
    setLanguageForTests('cs');
  }
}

describe('NameChoices', () => {
  it('cleans the list, picks a mode and never emits an empty enum', () => {
    const choices = new NameChoices([' Jídlo ', 'Jídlo', '', '—', 'Bydlení\nnájem', 'jídlo']);
    expect(choices.names).toEqual(['Jídlo', 'Bydlení nájem', 'jídlo']);
    expect(choices.mode).toBe('ENUM');
    expect(choices.match('Jídlo')).toBe(' Jídlo ');
    expect(choices.match('jídlo')).toBe('jídlo');
    expect(choices.match('JÍDLO')).toBe(' Jídlo ');
    expect(choices.match('—')).toBeNull();
    expect(choices.match('Zábava')).toBeNull();
    expect(choices.match(null)).toBeNull();
    expect(choices.scalarSchema('x')?.enum).toEqual(['Jídlo', 'Bydlení nájem', 'jídlo', '—']);

    const none = new NameChoices([' ', '—']);
    expect(none.mode).toBe('NONE');
    expect(none.scalarSchema('x')).toBeNull();
    expect(none.listedInPrompt().scalarSchema('x')).toBeNull();

    const many = new NameChoices(Array.from({ length: 150 }, (_, i) => `K${i + 1}`));
    expect(many.names).toHaveLength(NameChoices.MAX_TOTAL);
    expect(many.mode).toBe('PROMPT_LIST');
    expect(many.scalarSchema('x')?.enum).toBeUndefined();
    expect(choices.listedInPrompt().mode).toBe('PROMPT_LIST');
    expect(choices.listedInPrompt().match('Jídlo')).toBe(' Jídlo ');
  });

  it('receipt categories are trimmed, deduplicated, capped and matched to the original string', () => {
    const options = new ReceiptCategories([' Jídlo ', 'Jídlo', '', '—', 'Bydlení']);
    expect(options.names).toEqual(['Jídlo', 'Bydlení']);
    expect(options.mode).toBe('ENUM');
    expect(options.match('jídlo')).toBe(' Jídlo ');
    expect(new ReceiptCategories([]).mode).toBe('NONE');
    const many = new ReceiptCategories(Array.from({ length: 150 }, (_, i) => `K${i + 1}`));
    expect(many.names).toHaveLength(ReceiptCategories.MAX_CATEGORIES);
    expect(many.mode).toBe('PROMPT_LIST');
  });
});

describe('Relative dates', () => {
  it('labels the Czech calendar for Thursday 2026-12-10', () => {
    const map = new Map(calendar(TODAY, 'cs'));
    expect(map.size).toBe(14);
    expect(map.get(TODAY)).toEqual(['dnes', 've čtvrtek']);
    expect(map.get('2026-12-09')).toEqual(['včera', 've středu']);
    expect(map.get('2026-12-08')).toEqual(['předevčírem', 'v úterý']);
    expect(map.get('2026-12-07')).toEqual(['v pondělí']);
    expect(map.get('2026-12-04')).toEqual(['v pátek', 'minulý pátek']);
    expect(map.get('2026-12-03')).toEqual(['minulý čtvrtek']);
    expect(map.get('2026-11-30')).toEqual(['minulé pondělí']);
    expect(map.get('2026-11-27')).toEqual([]);
  });

  it('labels the English calendar', () => {
    const map = new Map(calendar(TODAY, 'en'));
    expect(map.get(TODAY)).toEqual(['today', 'on Thursday']);
    expect(map.get('2026-12-09')).toEqual(['yesterday', 'on Wednesday', 'last Wednesday']);
    expect(map.get('2026-12-08')).toEqual(['the day before yesterday', 'on Tuesday', 'last Tuesday']);
    expect(map.get('2026-12-04')).toEqual(['on Friday', 'last Friday', 'Friday last week']);
    expect(map.get('2026-12-03')).toEqual(['last Thursday', 'Thursday last week']);
    expect(map.get('2026-11-30')).toEqual(['Monday last week']);
    expect(map.get('2026-11-27')).toEqual([]);
    expect(dayName(4, 'en')).toBe('Thursday');
  });

  it('resolves Czech date phrases deterministically', () => {
    const resolve = (phrase: string | null) => resolveDate(phrase, TODAY);
    expect(resolve('dnes')).toBe(TODAY);
    expect(resolve('dneska ráno')).toBe(TODAY);
    expect(resolve('včera večer')).toBe('2026-12-09');
    expect(resolve('předevčírem')).toBe('2026-12-08');
    expect(resolve('v pondělí')).toBe('2026-12-07');
    expect(resolve('v pátek')).toBe('2026-12-04');
    expect(resolve('minulý pátek')).toBe('2026-12-04');
    expect(resolve('minulý čtvrtek')).toBe('2026-12-03');
    expect(resolve('ve čtvrtek')).toBe(TODAY);
    expect(resolve('minulé pondělí')).toBe('2026-11-30');
    expect(resolve('minulou neděli')).toBe('2026-12-06');
    expect(resolve('5. 12.')).toBe('2026-12-05');
    expect(resolve('5.12.')).toBe('2026-12-05');
    expect(resolve('24. prosince')).toBe('2025-12-24');
    expect(resolve('1. března')).toBe('2026-03-01');
    expect(resolve('1. 3. 2019')).toBe('2019-03-01');
    expect(resolve('pátého')).toBeNull();
    expect(resolve('příští pátek')).toBeNull();
    expect(resolve('předminulý pátek')).toBeNull();
    expect(resolve('před týdnem')).toBeNull();
    expect(resolve('31. 2.')).toBeNull();
    expect(resolve('v 10.30')).toBeNull();
    expect(resolve(null)).toBeNull();
    expect(resolve(' ')).toBeNull();
  });

  it('resolves English date phrases in the Czech UI as well', () => {
    const resolve = (phrase: string) => resolveDate(phrase, TODAY);
    expect(resolve('today')).toBe(TODAY);
    expect(resolve('Tonight')).toBe(TODAY);
    expect(resolve('this morning')).toBe(TODAY);
    expect(resolve('yesterday')).toBe('2026-12-09');
    expect(resolve('yesterday evening')).toBe('2026-12-09');
    expect(resolve('last night')).toBe('2026-12-09');
    expect(resolve('the day before yesterday')).toBe('2026-12-08');
    expect(resolve('on Monday')).toBe('2026-12-07');
    expect(resolve('Thursday')).toBe(TODAY);
    expect(resolve('last Monday')).toBe('2026-12-07');
    expect(resolve('last Thursday')).toBe('2026-12-03');
    expect(resolve('last Friday')).toBe('2026-12-04');
    expect(resolve('Monday last week')).toBe('2026-11-30');
    expect(resolve('last week on Friday')).toBe('2026-12-04');
    expect(resolve('Dec 5')).toBe('2026-12-05');
    expect(resolve('5 December')).toBe('2026-12-05');
    expect(resolve('December 24th')).toBe('2025-12-24');
    expect(resolve('5th of March 2026')).toBe('2026-03-05');
    expect(resolve('March 1, 2019')).toBe('2019-03-01');
    expect(resolve('2026-12-05')).toBe('2026-12-05');
    expect(resolve('next Friday')).toBeNull();
    expect(resolve('this Friday')).toBeNull();
    expect(resolve('the Friday before last')).toBeNull();
    expect(resolve('a week ago')).toBeNull();
    expect(resolve('Feb 31')).toBeNull();
    expect(resolve('12/5')).toBeNull();
  });
});

describe('Amounts', () => {
  it('accepts Czech notation and rejects ambiguous or non-positive values', () => {
    const text = (value: string) => amountOrNull(value)?.toFixed() ?? null;
    expect(text('1 250')).toBe('1250');
    expect(text('1 250,50')).toBe('1250.5');
    expect(text(`1${NBSP}250`)).toBe('1250');
    expect(text('1250 Kč')).toBe('1250');
    expect(text('1250 KČ')).toBe('1250');
    expect(text('20 eur')).toBe('20');
    expect(text('20 dollars')).toBe('20');
    expect(text('1250,-')).toBe('1250');
    expect(text('12,5')).toBe('12.5');
    expect(text('12.50')).toBe('12.5');
    expect(text('1,250')).toBeNull();
    expect(text('1.234,50')).toBeNull();
    expect(text('-50')).toBeNull();
    expect(text('0')).toBeNull();
    expect(text('hodně')).toBeNull();
    expect(amountOrNull(new JsonNumber('45000'))?.toFixed()).toBe('45000');
    expect(amountOrNull(new JsonNumber('12.5'))?.toFixed()).toBe('12.5');
    expect(amountOrNull(new JsonNumber('12.555'))).toBeNull();
    expect(amountOrNull(new JsonNumber('-3'))).toBeNull();
    expect(amountOrNull(45000)?.toFixed()).toBe('45000');
  });

  it('reads the money literals of a sentence without dates and times', () => {
    expect(plain(sentenceAmounts('včera benzín 1 250 z karty'))).toEqual(['1250']);
    expect(plain(sentenceAmounts('nákup 1 250,50 Kč'))).toEqual(['1250.5']);
    expect(plain(sentenceAmounts('5. 12. v 12:30 oběd 300'))).toEqual(['300']);
    expect(plain(sentenceAmounts('24. prosince dárek 189'))).toEqual(['189']);
    expect(plain(sentenceAmounts('oběd za dvě stě'))).toEqual([]);
    expect(plain(sentenceAmounts('yesterday fuel 1,250 from card'))).toEqual(['1250']);
    expect(plain(sentenceAmounts('groceries $1,250.50 at Tesco'))).toEqual(['1250.5']);
    expect(plain(sentenceAmounts('lunch 12.50 on Dec 5 at 12:30'))).toEqual(['12.5']);
    expect(plain(sentenceAmounts('coffee 4.20 at 10am'))).toEqual(['4.2']);
    expect(plain(sentenceAmounts('rent 2026-12-01 1 500'))).toEqual(['1500']);
    expect(plain(sentenceAmounts('nákup 1.250,50 Kč'))).toEqual(['1250.5']);
  });

  it('keeps the literal text of JSON numbers', () => {
    const parsed = json('{"total":1275.50,"n":45000}');
    expect(parsed.total).toBeInstanceOf(JsonNumber);
    // Where the runtime offers the reviver source text the trailing zero is kept; either way the value is exact.
    expect(new Big((parsed.total as JsonNumber).text).eq('1275.5')).toBe(true);
    expect(JSON.stringify(parsed)).toBe('{"total":1275.5,"n":45000}');
  });
});

describe('Sentence validation', () => {
  const lists = new TextEntryLists(new NameChoices(['ČSOB osobní', 'Peněženka', 'Spořicí účet']), new NameChoices(['Jídlo', 'Auto']), new NameChoices(['Jídlo']));
  const context: TransactionParseContext = {
    today: TODAY,
    accounts: ['ČSOB osobní', 'Peněženka', 'Spořicí účet'],
    categories: ['Jídlo', 'Auto'],
    budgets: ['Jídlo'],
    defaultAccount: 'ČSOB osobní',
    currencyCode: 'CZK',
  };
  const parse = (answer: string, sentence = 'věta bez číslic', ctx = context) => toParsedTransaction(json(answer), sentence, lists, ctx);

  it('lets the resolver win over a wrong model date and drops dates outside the window', () => {
    const parsed = parse('{"type":"withdrawal","amount":"189","date_phrase":"předevčírem","date":"2026-12-07","description":"Oběd","account":"Peněženka","category":"Jídlo","budget":"—","confidence":0.9}');
    expect(parsed.date).toBe('2026-12-08');
    expect(parsed.sourceAccount).toBe('Peněženka');
    expect(parsed.warnings).toEqual([]);

    const soon = parse('{"type":"withdrawal","amount":"189","date_phrase":"příští pátek","date":"2027-01-09","description":"Oběd","account":"—"}');
    expect(soon.date).toBe('2027-01-09');
    expect(soon.sourceAccount).toBe('ČSOB osobní');
    expect(soon.warnings).toEqual([sentenceTexts.warningDefaultAccount('ČSOB osobní')]);

    const tomorrow = parse('{"type":"withdrawal","amount":"189","date_phrase":null,"date":"2026-12-11","description":"Oběd","account":"Peněženka"}', 'zítra zaplatím oběd 189');
    expect(tomorrow.date).toBe('2026-12-11');
    expect(tomorrow.warnings).toEqual([]);

    const unexplained = parse('{"type":"withdrawal","amount":"845","date_phrase":"15.12","date":"2026-12-15","description":"Nákup","account":"Peněženka"}', '15.12 nákup Albert 845');
    expect(unexplained.date).toBe(TODAY);
    expect(unexplained.warnings).toEqual([sentenceTexts.warningFutureDate(`15.${NBSP}12.${NBSP}2026`)]);

    const explicit = parse('{"type":"withdrawal","amount":"845","date_phrase":"20. 12. 2026","date":"2026-12-20","description":"Nákup","account":"Peněženka"}', '20. 12. 2026 nákup Albert 845');
    expect(explicit.date).toBe('2026-12-20');
    expect(explicit.warnings).toEqual([]);

    const far = parse('{"type":"withdrawal","amount":"189","date":"2027-01-10","description":"Oběd","account":"Peněženka"}');
    expect(far.date).toBeNull();
    expect(far.warnings).toEqual([sentenceTexts.warningDateRange(`10.${NBSP}1.${NBSP}2027`)]);

    const garbage = parse('{"type":"withdrawal","amount":"189","date":"včera","description":"Oběd","account":"Peněženka"}');
    expect(garbage.date).toBeNull();
    expect(garbage.warnings).toEqual([sentenceTexts.warningDate()]);
  });

  it('reports a different number in the sentence and an unknown type', () => {
    const parsed = parse('{"type":"refund","amount":"200","date":"2026-12-10","description":"Oběd","account":"Peněženka","category":"Jídlo"}', 'oběd 189 a dýško');
    expect(parsed.type).toBeNull();
    expect(parsed.amount?.eq(200)).toBe(true);
    expect(parsed.category).toBe('Jídlo');
    expect(parsed.warnings).toEqual([sentenceTexts.warningType(), sentenceTexts.warningAmountCheck()]);
  });

  it('needs different transfer accounts and reports a missing target', () => {
    const same = parse('{"type":"transfer","amount":"500","date":"2026-12-10","description":"Převod","account":"Peněženka","to_account":"peněženka","counterparty":"Banka","budget":"Jídlo"}');
    expect(same.sourceAccount).toBe('Peněženka');
    expect(same.destinationAccount).toBeNull();
    expect(same.counterparty).toBeNull();
    expect(same.budget).toBeNull();
    expect(same.warnings).toEqual([sentenceTexts.warningTransferSame()]);

    const defaulted = parse('{"type":"transfer","amount":"500","date":"2026-12-10","description":"Převod","account":"—","to_account":"Spořicí účet"}');
    expect(defaulted.sourceAccount).toBe('ČSOB osobní');
    expect(defaulted.destinationAccount).toBe('Spořicí účet');
    expect(defaulted.warnings).toEqual([sentenceTexts.warningDefaultAccount('ČSOB osobní')]);

    const toDefault = parse('{"type":"transfer","amount":"500","date":"2026-12-10","description":"Převod","account":"—","to_account":"ČSOB osobní"}');
    expect(toDefault.sourceAccount).toBeNull();
    expect(toDefault.destinationAccount).toBe('ČSOB osobní');
    expect(toDefault.warnings).toEqual([sentenceTexts.warningAccount()]);

    const noTarget = parse('{"type":"transfer","amount":"500","date":"2026-12-10","description":"Převod","account":"Peněženka","to_account":"—"}');
    expect(noTarget.destinationAccount).toBeNull();
    expect(noTarget.warnings).toEqual([sentenceTexts.warningTransferTarget()]);

    const unknownTarget = parse('{"type":"transfer","amount":"500","date":"2026-12-10","description":"Převod","account":"Peněženka","to_account":"Revolut"}');
    expect(unknownTarget.warnings).toEqual([sentenceTexts.warningUnknownAccount('Revolut')]);
  });

  it('reports a missing account without a default account; a sentence with nothing usable is unreadable', () => {
    const parsed = parse('{"type":"withdrawal","amount":"189","date":"2026-12-10","description":"Oběd","account":"—","counterparty":"Bistro"}', 'věta bez číslic', { ...context, defaultAccount: 'Zrušený účet' });
    expect(parsed.sourceAccount).toBeNull();
    expect(parsed.counterparty).toBe('Bistro');
    expect(parsed.warnings).toEqual([sentenceTexts.warningAccount()]);

    expect(parse('{"type":"deposit","amount":"100","date":"2026-12-10","description":" ","account":"Peněženka","counterparty":"Petr"}').description).toBe('Petr');

    let error: unknown = null;
    try {
      parse('{"type":"withdrawal","amount":null,"date":"2026-12-10","description":"Pozdrav","account":"—","to_account":"—","counterparty":null,"category":"—","budget":"—","confidence":0.1}', 'ahoj');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).message).toBe(sentenceTexts.unreadableNothing());
  });

  it('parses an English sentence in the Czech UI with Czech warnings and keeps English future dates', () => {
    const parsed = parse('{"type":"withdrawal","amount":"1250","date_phrase":"yesterday","date":"2026-12-08","description":"Tankování","account":"—","category":"Auto","budget":"—","confidence":0.9}', 'yesterday fuel 1,250 from card');
    expect(parsed.date).toBe('2026-12-09');
    expect(parsed.amount?.eq(1250)).toBe(true);
    expect(parsed.sourceAccount).toBe('ČSOB osobní');
    expect(parsed.warnings).toEqual([sentenceTexts.warningDefaultAccount('ČSOB osobní')]);
    expect(parsed.warnings[0].startsWith('Účet nebyl')).toBe(true);

    const tomorrow = parse('{"type":"withdrawal","amount":"189","date_phrase":null,"date":"2026-12-11","description":"Lunch","account":"Peněženka"}', 'tomorrow lunch 189');
    expect(tomorrow.date).toBe('2026-12-11');
    expect(tomorrow.warnings).toEqual([]);
  });

  it('drops empty lists from the schema and sends no sampling parameters', () => {
    const schema = transactionTextSchema(new TextEntryLists(new NameChoices([]), new NameChoices(['Jídlo']), new NameChoices([])));
    const props = schema.properties as Record<string, unknown>;
    const required = schema.required as string[];
    for (const field of ['account', 'to_account', 'budget']) {
      expect(field in props).toBe(false);
      expect(required).not.toContain(field);
    }
    expect('category' in props && required.includes('category')).toBe(true);
    const text = JSON.stringify(transactionTextRequest('oběd 150', lists, TODAY, 'CZK'));
    for (const forbidden of ['temperature', 'topP', 'topK', 'candidateCount', 'maxOutputTokens', 'thinkingConfig']) expect(text).not.toContain(forbidden);
    expect(text).toContain('"store":false');
  });

  it('asks for English output with the English UI and labels the calendar in both languages', () => {
    const [system, user, schema] = english(() => [
      transactionTextSystemPrompt(lists),
      transactionTextUserPrompt('yesterday fuel 1,250 from card', lists, TODAY, 'CZK'),
      transactionTextSchema(lists),
    ] as const);
    expect(system.startsWith('You are an assistant')).toBe(true);
    expect(system).toContain('description: a short description in English');
    expect(system).toContain('"From card" or "by card"');
    expect(system).not.toContain('Pravidla');
    expect(user.startsWith('Today is Thursday 2026-12-10. This week: 2026-12-07 to 2026-12-13. Last week: 2026-11-30 to 2026-12-06.')).toBe(true);
    expect(user).toContain('\n- 2026-12-09 Wednesday: yesterday, on Wednesday, last Wednesday, včera, ve středu');
    expect(user).toContain('Default currency: CZK.');
    expect(user).toContain('Own accounts:\n- ČSOB osobní\n- Peněženka\n- Spořicí účet');
    expect(user.endsWith('Sentence: "yesterday fuel 1,250 from card"')).toBe(true);
    expect(((schema.properties as Record<string, Record<string, unknown>>).description).description).toBe('Short English description, at most 60 characters');

    const czechUser = transactionTextUserPrompt('včera benzín', lists, TODAY, null);
    expect(czechUser).toContain('\n- 2026-12-09 středa: včera, ve středu, yesterday, on Wednesday, last Wednesday');
    expect(transactionTextSystemPrompt(lists)).toContain('description: krátký popis v češtině');
  });
});

describe('Receipt and rule prompts in English', () => {
  it('ask for English texts and still understand Czech receipts', () => {
    const categories = new ReceiptCategories(['Groceries']);
    const system = english(() => receiptSystemPrompt(categories));
    expect(system).toContain('a short description of the transaction in English');
    expect(system).toContain('Zaokrouhlení');
    expect(english(() => receiptUserPrompt(categories, 'CZK', TODAY))).toBe('Extract the data from this receipt. Today: 2026-12-10. Default currency: CZK.');
    expect(english(() => smokeTestPrompt())).toBe('Reply only: OK');

    const ruleSystem = english(() => ruleSuggestionSystemPrompt([SET_CATEGORY]));
    expect(ruleSystem).toContain('title: a short rule title in English');
    expect(ruleSystem).toContain('lists of allowed categories.');
    const row = english(() => ruleRowJson(new RuleBatch([cand('1', 'CARD PAYMENT 516844******1234 TESCO', 'Tesco', '12.5', 'withdrawal')]).rows[0]));
    expect(JSON.stringify(row)).toBe('{"id":1,"type":"expense","counterparty":"Tesco","description":"CARD PAYMENT [number] TESCO","amount":"12.50"}');
  });
});

const cand = (id: string, description: string, counterparty: string | null, amount: string, type: string): RuleCandidate => ({
  id, description, counterparty, amount: new Big(amount), type,
});

describe('Rule suggestions', () => {
  it('masks cards, accounts, IBANs, e-mails and long numbers but keeps short ones', () => {
    expect(privacyMask.mask('PLATBA KARTOU 516844******1234 ALBERT')).toBe('PLATBA KARTOU [číslo] ALBERT');
    expect(privacyMask.mask('Na účet 123-1234567890/0800')).toBe('Na účet [účet]');
    expect(privacyMask.mask('Na účet 2000145399/0800')).toBe('Na účet [účet]');
    expect(privacyMask.mask('IBAN CZ65 0800 0000 1920 0014 5399 konec')).toBe('IBAN [IBAN] konec');
    expect(privacyMask.mask('VS 1234567890')).toBe('VS [číslo]');
    expect(privacyMask.mask('Tel. 777 123 456')).toBe('Tel. [číslo]');
    expect(privacyMask.mask('Pro jan.novak@example.cz')).toBe('Pro [e-mail]');
    expect(privacyMask.mask('ALBERT 0123')).toBe('ALBERT 0123');
    expect(privacyMask.mask('CZ12 ALBERT VYSOCANY PRAHA')).toBe('CZ12 ALBERT VYSOCANY PRAHA');
    expect(privacyMask.mask('Nájem 11/2026')).toBe('Nájem [číslo]');
    expect(english(() => privacyMask.mask('Pay 2000145399/0800 jan@example.com'))).toBe('Pay [account] [email]');
  });

  // The same texts as in the Android app (TextFeaturesLogicTest.kt): change both together.
  it('maskAccounts finds IBANs in small letters and with other separators, and stops where the IBAN ends', () => {
    expect(privacyMask.maskAccounts('iban cz65 0800 0000 1920 0014 5399 konec')).toBe('iban [IBAN] konec');
    expect(privacyMask.maskAccounts('cz6508000000192000145399')).toBe('[IBAN]');
    expect(privacyMask.maskAccounts('CZ65\u00a00800\u00a00000\u00a01920\u00a00014\u00a05399')).toBe('[IBAN]');
    expect(privacyMask.maskAccounts('CZ65-0800-0000-1920-0014-5399')).toBe('[IBAN]');
    expect(privacyMask.maskAccounts('DE89 3704 0044 0532 0130 00')).toBe('[IBAN]');
    expect(privacyMask.maskAccounts('GB82 WEST 1234 5698 7654 32')).toBe('[IBAN]');
    // The amount behind an IBAN stays (the e-mail payments are checked against the sent text).
    expect(privacyMask.maskAccounts('IBAN CZ65 0800 0000 1920 0014 5399 1 250,00 CZK')).toBe('IBAN [IBAN] 1 250,00 CZK');
    // A mistyped IBAN in capitals is still masked whole; words that only begin like one are not.
    expect(privacyMask.maskAccounts('CZ66 0800 0000 1920 0014 5399')).toBe('[IBAN]');
    expect(privacyMask.maskAccounts('ab12 cdefghijklmno pqrs')).toBe('ab12 cdefghijklmno pqrs');
  });

  it('maskAccounts finds account numbers written with spaces and short ones, but no months or invoice numbers', () => {
    expect(privacyMask.maskAccounts('Na účet 123 456 789 / 0800')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('Na účet 123456789 / 0100')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('Na účet 19 - 123 456 789 / 0800')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('Na účet 123\u00a0456\u00a0789/0800')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('Účet 12345/0800')).toBe('Účet [účet]');
    expect(privacyMask.maskAccounts('Účet 123/2010')).toBe('Účet 123/2010');
    expect(privacyMask.maskAccounts('Faktura 150/2026')).toBe('Faktura 150/2026');
    expect(privacyMask.maskAccounts('Platba 500 12345/0800')).toBe('Platba 500 [účet]');
  });

  it('maskAccounts hides a whole card number, not other long numbers', () => {
    expect(privacyMask.maskAccounts('Karta 4111 1111 1111 1111')).toBe('Karta [číslo]');
    expect(privacyMask.maskAccounts('Karta 4111-1111-1111-1111')).toBe('Karta [číslo]');
    expect(privacyMask.maskAccounts('Karta 4111111111111111')).toBe('Karta [číslo]');
    expect(privacyMask.maskAccounts('Karta 378282246310005')).toBe('Karta [číslo]');
    // No valid check digit: an order number.
    expect(privacyMask.maskAccounts('Obj. 4111 1111 1111 1112')).toBe('Obj. 4111 1111 1111 1112');
    expect(privacyMask.maskAccounts('Částka 1 250 000,00 CZK')).toBe('Částka 1 250 000,00 CZK');
  });

  it('maskAccounts hides only IBANs and account numbers', () => {
    expect(privacyMask.maskAccounts('Na účet 123-1234567890/0800')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('Na účet 2000145399/0800')).toBe('Na účet [účet]');
    expect(privacyMask.maskAccounts('IBAN CZ65 0800 0000 1920 0014 5399 konec')).toBe('IBAN [IBAN] konec');
    expect(privacyMask.maskAccounts('VS 1234567890')).toBe('VS 1234567890');
    expect(privacyMask.maskAccounts('Tel. 777 123 456')).toBe('Tel. 777 123 456');
    expect(privacyMask.maskAccounts('Pro jan.novak@example.cz')).toBe('Pro jan.novak@example.cz');
    expect(privacyMask.maskAccounts('PLATBA KARTOU 516844******1234 ALBERT')).toBe('PLATBA KARTOU 516844******1234 ALBERT');
    expect(privacyMask.maskAccounts('Nájem 11/2026')).toBe('Nájem 11/2026');
    expect(privacyMask.maskAccounts('CZ12 ALBERT VYSOCANY PRAHA')).toBe('CZ12 ALBERT VYSOCANY PRAHA');
  });

  it('compares account triggers like PHP strtolower (ASCII only)', () => {
    const batch = new RuleBatch([cand('1', 'Záloha elektřina', 'ČEZ Prodej', '1500', 'withdrawal'), cand('2', 'Vratka', 'ČEZ Prodej', '300', 'deposit')]);
    const withdrawal = batch.rows[0];
    expect(ruleMatches('destination_account_is', 'ČEZ prodej', withdrawal)).toBe(true);
    expect(ruleMatches('destination_account_is', 'čez prodej', withdrawal)).toBe(false);
    expect(ruleMatches('destination_account_contains', 'ČEZ', withdrawal)).toBe(true);
    expect(ruleMatches('source_account_is', 'ČEZ Prodej', withdrawal)).toBe(false);
    expect(ruleMatches('source_account_is', 'ČEZ Prodej', batch.rows[1])).toBe(true);
    expect(ruleMatches('description_contains', 'ELEKTŘINA', withdrawal)).toBe(true);
    expect(ruleMatches('description_starts', 'záloha', withdrawal)).toBe(true);
    expect(ruleMatches('description_starts', 'elektřina', withdrawal)).toBe(false);
  });

  it('accepts only specific trigger values', () => {
    const usable = (value: string, type = 'description_contains') => isUsableTriggerValue(type, value);
    expect(usable('ALBERT')).toBe(true);
    expect(usable('O2', 'destination_account_is')).toBe(true);
    expect(usable('O2')).toBe(false);
    expect(usable('Platba')).toBe(false);
    expect(usable('s.r.o.')).toBe(false);
    expect(usable('PRAHA')).toBe(false);
    expect(usable('12345')).toBe(false);
    expect(usable('SHELL "PRAHA"')).toBe(false);
    expect(usable('[číslo] ALBERT')).toBe(false);
    expect(usable('=description')).toBe(false);
    expect(usable('ALBERT\nPRAHA')).toBe(false);
    expect(usable('A'.repeat(255))).toBe(true);
    expect(usable('A'.repeat(256))).toBe(false);
    expect(usable('Card payment')).toBe(false);
    expect(usable('Ltd')).toBe(false);
    expect(usable('[number] TESCO')).toBe(false);
    expect(usable('TESCO')).toBe(true);
  });

  it('drops duplicates, unknown types and empty rows and never sends a transfer account', () => {
    const batch = new RuleBatch([
      cand('1', 'ALBERT', 'Albert', '10', 'withdrawal'),
      cand('1', 'ALBERT again', 'Albert', '10', 'withdrawal'),
      cand('2', 'Počáteční zůstatek', null, '10', 'opening balance'),
      cand('3', ' ', null, '10', 'withdrawal'),
      cand('4', 'Výběr', 'Cash account', '500', 'Withdrawal'),
      cand('5', 'Spoření', 'Spořicí účet', '500', 'transfer'),
    ]);
    expect(batch.rows.map((r) => r.candidate.id)).toEqual(['1', '4', '5']);
    expect(batch.rows.map((r) => r.localId)).toEqual([1, 2, 3]);
    expect(batch.rows[1].counterparty).toBeNull();
    expect(batch.rows[1].type).toBe('withdrawal');
    expect(batch.rows[2].maskedCounterparty).toBeNull();
    expect(JSON.stringify(ruleRowJson(batch.rows[0]))).toBe('{"id":1,"typ":"výdaj","protistrana":"Albert","popis":"ALBERT","castka":"10.00"}');
  });
});

describe('English messages and formats', () => {
  it('uses English texts, number and date formats with the English UI', () => {
    english(() => {
      expect(sentenceTexts.warningUnknownAccount('Revolut')).toBe('The account “Revolut” is not one of your accounts, so it was not used.');
      expect(sentenceTexts.unreadableTooLong(500)).toBe('The text is too long. Please shorten it to at most 500 characters.');
      expect(receiptTexts.unreadableTruncated()).toBe("The model's answer was cut short. Please try again, or choose another model in the settings.");
      expect(aiFormat.date('2019-03-01')).toBe(`Mar${NBSP}1, 2019`);
      expect(aiFormat.money(new Big('1234.5'), 'CZK')).toBe(`1,234.50${NBSP}CZK`);
      expect(receiptNotes([{ name: 'Rohlík', quantity: new Big(2), amount: new Big('7.8') }], 'CZK')).toBe(`2× Rohlík … 7.80${NBSP}CZK`);
      const lists = new TextEntryLists(new NameChoices(['Peněženka']), new NameChoices([]), new NameChoices([]));
      const parsed = toParsedTransaction(json('{"type":"withdrawal","amount":"189","date":"2027-01-10","description":"Lunch","account":"Peněženka"}'), 'lunch 189', lists, {
        today: TODAY, accounts: ['Peněženka'], categories: [], budgets: [],
      });
      expect(parsed.date).toBeNull();
      expect(parsed.warnings).toEqual([`The date Jan${NBSP}10, 2027 is outside the expected range, so it was not used.`]);
    });
    expect(sentenceTexts.warningUnknownAccount('Revolut')).toBe('Účet „Revolut“ mezi vašimi účty není, proto nebyl použit.');
  });
});

describe('maskedMail', () => {
  it('reads a megabyte without an address at once (regression: minutes as an unbounded pattern)', async () => {
    const { maskedMail } = await import('./mailPayments');
    const started = Date.now();
    // Too long to send, which is found out only after masking.
    expect(() => maskedMail('x'.repeat(1_000_000))).toThrow();
    expect(() => maskedMail('1 '.repeat(500_000))).toThrow();
    expect(Date.now() - started).toBeLessThan(3000);
    expect(maskedMail('Dotaz na jan.novak@example.cz, karta 5168')).toBe('Dotaz na [e-mail], karta 5168');
  });
});
