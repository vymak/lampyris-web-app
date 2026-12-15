import { beforeEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { AiError, type ParsedTransaction } from '@/domain/ai';
import type { Suggestion } from '@/domain/models';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { accountField, accountFieldOf, newEditorForm, splitForm, type EditorForm } from './editorLogic';
import {
  bestTranscript, cleanSentence, isSentenceTooLong, matchOwnAccount, matchSentenceTags, ownSentenceAccounts, parsedTransactionType,
  sentenceErrorMessage, sentenceFilledFields, sentenceParseContext, sentenceResultOf, speechLanguageTag, voiceErrorKey, webTextConsentText,
  withParsedSentence,
} from './sentenceLogic';
import { CZK, EUR, account } from './testFixtures';

beforeEach(() => setLanguageForTests('cs'));

function parsed(fields: Partial<ParsedTransaction> = {}): ParsedTransaction {
  return {
    type: 'withdrawal',
    amount: new Big('1250'),
    currencyCode: null,
    date: '2026-12-09',
    description: 'Benzín',
    sourceAccount: 'Běžný účet',
    destinationAccount: null,
    counterparty: 'Shell',
    category: 'auto',
    budget: 'Doprava',
    tags: [],
    warnings: [],
    ...fields,
  };
}

const checking = accountFieldOf(account());
const savings = accountFieldOf(account({ id: '2', name: 'Spoření', currency: CZK }));
const euro = accountFieldOf(account({ id: '3', name: 'Eurový účet', currency: EUR }));
const loan = accountFieldOf(account({ id: '4', name: 'Hypotéka', type: 'LIABILITY', liabilityType: 'mortgage' }));
const own = [checking, savings, euro, loan];
const budgets: Suggestion[] = [{ id: '7', name: 'Doprava' }, { id: null, name: 'Bez rozpočtu' }];
const categories = ['Auto', 'Potraviny'];

const form = (fields: Partial<EditorForm> = {}): EditorForm => ({ ...newEditorForm('WITHDRAWAL', '2026-12-10', '14:05', 1), ...fields });

describe('sentence text', () => {
  it('is one line and has a length limit', () => {
    expect(cleanSentence('včera\nbenzín\r\n1250')).toBe('včera benzín  1250');
    expect(isSentenceTooLong('a'.repeat(2000))).toBe(false);
    expect(isSentenceTooLong('a'.repeat(2001))).toBe(true);
    expect(isSentenceTooLong(` ${'a'.repeat(2000)} `)).toBe(false);
  });

  it('dictates in the UI language', () => {
    expect(speechLanguageTag('cs', ['en-GB'])).toBe('cs-CZ');
    expect(speechLanguageTag('en', ['cs-CZ', 'en-GB'])).toBe('en-GB');
    expect(speechLanguageTag('en', ['en'])).toBe('en-US');
  });
});

describe('sentence context', () => {
  it('sends only active own accounts', () => {
    const list = [
      account(),
      account({ id: '1' }),
      account({ id: '5', name: 'Starý', active: false }),
      account({ id: '6', name: 'Albert', type: 'EXPENSE' }),
      account({ id: '4', name: 'Hypotéka', type: 'LIABILITY' }),
      account({ id: '8', name: ' ' }),
    ];
    expect(ownSentenceAccounts(list).map((a) => a.id)).toEqual(['1', '4']);
  });

  it('names the preferred account and cleans the lists', () => {
    const accounts = [account(), account({ id: '2', name: 'Spoření' })];
    const context = sentenceParseContext('2026-12-10', accounts, [' Auto ', 'Auto', ''], budgets, [null, '9', '2', '1'], ' CZK ');
    expect(context).toEqual({
      today: '2026-12-10',
      accounts: ['Běžný účet', 'Spoření'],
      categories: ['Auto'],
      budgets: ['Doprava'],
      defaultAccount: 'Spoření',
      currencyCode: 'CZK',
    });
    expect(sentenceParseContext('2026-12-10', accounts, [], [], [], null).defaultAccount).toBeNull();
  });
});

describe('matching', () => {
  it('reads the editable types only', () => {
    expect(parsedTransactionType('deposit')).toBe('DEPOSIT');
    expect(parsedTransactionType('Transfer')).toBe('TRANSFER');
    expect(parsedTransactionType('reconciliation')).toBeNull();
    expect(parsedTransactionType(null)).toBeNull();
  });

  it('finds own accounts by name', () => {
    expect(matchOwnAccount('spoření', own)).toBe(savings);
    expect(matchOwnAccount('Neznámý', own)).toBeNull();
    expect(matchOwnAccount(null, own)).toBeNull();
  });

  it('keeps existing tags with their spelling and skips unknown ones', () => {
    expect(matchSentenceTags([' dovolená ', 'Dovolená', 'nový', 'NOVÝ', ''], ['Dovolená', 'Práce'])).toEqual({ kept: ['Dovolená'], skipped: ['nový'] });
  });
});

describe('withParsedSentence', () => {
  it('fills a withdrawal', () => {
    const counterparty = accountField({ text: 'Shell', id: '30', type: 'Expense account' });
    const filled = withParsedSentence(form(), parsed({ tags: [] }), own, counterparty, categories, budgets, ['Auto'], CZK);
    expect(filled.asset).toBe(checking);
    expect(filled.date).toBe('2026-12-09');
    expect(filled.time).toBe('14:05');
    const first = filled.splits[0];
    expect(first.amount).toBe('1250');
    expect(first.description).toBe('Benzín');
    expect(first.counterparty).toBe(counterparty);
    expect(first.category).toBe('Auto');
    expect(first.budgetId).toBe('7');
    expect(first.tags).toEqual(['Auto']);
  });

  it('switches the type and takes the deposit account from either side', () => {
    const filled = withParsedSentence(form(), parsed({ type: 'deposit', sourceAccount: 'Spoření', destinationAccount: null, budget: 'Doprava' }), own, null, categories, budgets, [], CZK);
    expect(filled.type).toBe('DEPOSIT');
    expect(filled.asset).toBe(savings);
    // Budgets only for withdrawals.
    expect(filled.splits[0].budgetId).toBeNull();
    // Description falls back to the counterparty's name.
    expect(withParsedSentence(form(), parsed({ description: null }), own, null, categories, budgets, [], CZK).splits[0].description).toBe('Shell');
  });

  it('fills a transfer only between compatible accounts', () => {
    const transfer = withParsedSentence(form(), parsed({ type: 'transfer', sourceAccount: 'Běžný účet', destinationAccount: 'Spoření' }), own, null, categories, budgets, [], CZK);
    expect(transfer.asset).toBe(checking);
    expect(transfer.destination).toBe(savings);
    expect(transfer.splits[0].counterparty).toEqual(accountField());
    const same = withParsedSentence(form(), parsed({ type: 'transfer', sourceAccount: 'Běžný účet', destinationAccount: 'běžný účet' }), own, null, categories, budgets, [], CZK);
    expect(same.destination).toEqual(accountField());
    const toLiability = withParsedSentence(form(), parsed({ type: 'transfer', destinationAccount: 'Hypotéka' }), own, null, categories, budgets, [], CZK);
    expect(toLiability.destination).toEqual(accountField());
  });

  it('puts an amount in another currency into the foreign amount', () => {
    const filled = withParsedSentence(form(), parsed({ amount: new Big('20'), currencyCode: 'EUR' }), own, null, categories, budgets, [], CZK);
    expect(filled.splits[0].amount).toBe('');
    expect(filled.splits[0].foreignAmount).toBe('20');
    expect(filled.splits[0].foreignCurrencyCode).toBe('EUR');
    const result = sentenceResultOf(parsed({ currencyCode: 'EUR' }), [], filled, CZK);
    expect(result.receiptCurrency).toBe('EUR');
    expect(result.accountCurrency).toBe('CZK');
    expect(result.foreignFilled).toBe(true);
  });

  it('fills the foreign amount of a transfer only in the destination currency', () => {
    const toEuro = withParsedSentence(form(), parsed({ type: 'transfer', amount: new Big('100'), currencyCode: 'EUR', destinationAccount: 'Eurový účet' }), own, null, categories, budgets, [], CZK);
    expect(toEuro.splits[0].foreignAmount).toBe('100');
    expect(toEuro.splits[0].knownForeignCurrency).toBe(EUR);
    const other = withParsedSentence(form(), parsed({ type: 'transfer', amount: new Big('100'), currencyCode: 'USD', destinationAccount: 'Spoření' }), own, null, categories, budgets, [], CZK);
    expect(other.splits[0].foreignAmount).toBe('');
    expect(other.splits[0].amount).toBe('');
    expect(sentenceResultOf(parsed({ currencyCode: 'USD' }), [], other, CZK).foreignFilled).toBe(false);
  });

  it('keeps the form for unknown names and types the editor cannot change', () => {
    const base = form({ splits: [splitForm(1, { category: 'Potraviny' })] });
    const filled = withParsedSentence(base, parsed({ category: 'Neznámá', budget: 'Neznámý', sourceAccount: 'Neznámý' }), own, null, categories, budgets, [], CZK);
    expect(filled.splits[0].category).toBe('Potraviny');
    expect(filled.splits[0].budgetId).toBeNull();
    expect(filled.asset).toEqual(base.asset);
    const reconciliation = form({ type: 'RECONCILIATION' });
    expect(withParsedSentence(reconciliation, parsed(), own, null, categories, budgets, [], CZK)).toBe(reconciliation);
  });

  it('lists the fields it fills', () => {
    expect(sentenceFilledFields(2)).toContain('FOREIGN_CURRENCY:2');
    expect(sentenceFilledFields(2)).toContain('ASSET');
  });

  it('reports warnings and skipped tags', () => {
    const result = sentenceResultOf(parsed({ warnings: ['Datum nejisté', ' '] }), ['nový'], form(), CZK);
    expect(result).toEqual({
      warnings: ['Datum nejisté'],
      receiptCurrency: null,
      accountCurrency: null,
      canUndo: true,
      source: 'SENTENCE',
      skippedTags: ['nový'],
      foreignFilled: false,
    });
  });
});

describe('speech recognition', () => {
  it('maps the browser errors', () => {
    expect(voiceErrorKey('aborted')).toBeNull();
    expect(voiceErrorKey('no-speech')).toBe('editor_voice_no_match');
    expect(voiceErrorKey('network')).toBe('editor_voice_network');
    expect(voiceErrorKey('audio-capture')).toBe('editor_voice_audio');
    expect(voiceErrorKey('not-allowed')).toBe('web_editor_voice_denied');
    expect(voiceErrorKey('bad-grammar')).toBe('editor_voice_failed');
  });

  it('takes the first non-blank alternative', () => {
    expect(bestTranscript([' ', ' včera benzín ', 'x'])).toBe('včera benzín');
    expect(bestTranscript([])).toBeNull();
  });
});

describe('messages', () => {
  it('speaks of the sentence where it matters', () => {
    expect(sentenceErrorMessage(new AiError('blocked', 'x'))).toBe(t('editor_sentence_error_blocked'));
    expect(sentenceErrorMessage(new AiError('unreadable', ''))).toBe(t('editor_sentence_error_unreadable'));
    expect(sentenceErrorMessage(new AiError('invalidKey', 'x'))).toBe(t('editor_receipt_error_invalid_key'));
    expect(sentenceErrorMessage(new Error('x'))).toBe(t('editor_sentence_error_generic'));
  });

  it('replaces the phone recognizer paragraph of the consent', () => {
    expect(webTextConsentText('A\n\nB\n\nC\n\nD', 'W')).toBe('A\n\nW\n\nC\n\nD');
    expect(webTextConsentText('A', 'W')).toBe('A\n\nW');
    const real = webTextConsentText(t('ai_text_consent_text'), t('web_editor_text_consent_voice'));
    expect(real).toContain(t('web_editor_text_consent_voice'));
    expect(real).not.toContain('v telefonu');
  });
});
