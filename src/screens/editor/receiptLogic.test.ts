import { beforeEach, describe, expect, it } from 'vitest';
import { Big } from '@/lib/decimal';
import { AiError, type ReceiptScan } from '@/domain/ai';
import type { AccountSuggestion } from '@/domain/models';
import { setLanguageForTests, t } from '@/i18n/i18n';
import { accountField, newEditorForm, splitForm, type EditorForm } from './editorLogic';
import {
  ReceiptFileError, appendNotes, fittingCounterparty, receiptAttachmentName, receiptCounterparty, receiptCounterpartyType, receiptCurrencyMismatch,
  receiptErrorMessage, receiptFilledFields, receiptResultOf, scaledSize, scannableKind, withReceipt,
} from './receiptLogic';
import { CZK } from './testFixtures';

beforeEach(() => setLanguageForTests('cs'));

function scan(fields: Partial<ReceiptScan> = {}): ReceiptScan {
  return {
    merchant: 'Albert',
    date: '2026-12-09',
    total: new Big('486.5'),
    currencyCode: 'CZK',
    items: [],
    description: null,
    categoryName: 'Potraviny',
    notes: 'Rohlíky 2× 12,90',
    warnings: [],
    ...fields,
  };
}

const suggestion = (fields: Partial<AccountSuggestion> = {}): AccountSuggestion => ({
  id: '20',
  name: 'Albert',
  nameWithBalance: null,
  type: 'Expense account',
  currency: CZK,
  ...fields,
});

const form = (fields: Partial<EditorForm> = {}): EditorForm => ({ ...newEditorForm('WITHDRAWAL', '2026-12-10', '14:05', 1), ...fields });

describe('scannableKind', () => {
  it('reads images and PDFs, by type or by extension', () => {
    expect(scannableKind('image/jpeg')).toBe('IMAGE');
    expect(scannableKind('image/heic; foo=bar')).toBe('IMAGE');
    expect(scannableKind('application/pdf')).toBe('PDF');
    expect(scannableKind('application/x-pdf')).toBe('PDF');
    expect(scannableKind('', 'uctenka.PDF')).toBe('PDF');
    expect(scannableKind('application/octet-stream', 'IMG_0042.jpg')).toBe('IMAGE');
    expect(scannableKind(null, 'faktura.docx')).toBeNull();
    expect(scannableKind('text/plain', 'a.pdf')).toBeNull();
    expect(scannableKind('image/svg+xml')).toBeNull();
  });
});

describe('scaledSize', () => {
  it('scales the long edge down to the limit and never enlarges', () => {
    expect(scaledSize(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(scaledSize(1200, 4800, 1600)).toEqual({ width: 400, height: 1600 });
    expect(scaledSize(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe('receiptAttachmentName', () => {
  it('names the photo after the date', () => expect(receiptAttachmentName('2026-12-10')).toBe('uctenka-20261210.jpg'));
});

describe('receipt counterparty', () => {
  it('is the expense account of a withdrawal and the revenue account of a deposit', () => {
    expect(receiptCounterpartyType('WITHDRAWAL')).toBe('Expense account');
    expect(receiptCounterpartyType('DEPOSIT')).toBe('Revenue account');
    expect(receiptCounterpartyType('TRANSFER')).toBeNull();
  });

  it('prefers an exact name, then one ignoring case, else free text', () => {
    const exact = receiptCounterparty(' Albert ', [suggestion({ id: '1', name: 'ALBERT' }), suggestion({ id: '2', name: 'Albert' })]);
    expect(exact?.id).toBe('2');
    expect(receiptCounterparty('albert', [suggestion({ id: '1', name: 'Albert' })])?.id).toBe('1');
    const free = receiptCounterparty('Lidl', [suggestion()]);
    expect(free).toEqual(accountField({ text: 'Lidl' }));
    expect(receiptCounterparty('  ', [suggestion()])).toBeNull();
    expect(receiptCounterparty(null, [])).toBeNull();
  });

  it('uses a picked account of another type by name only', () => {
    const picked = accountField({ text: 'Albert', id: '20', type: 'Expense account' });
    expect(fittingCounterparty(picked, 'Expense account')).toBe(picked);
    expect(fittingCounterparty(picked, 'Revenue account')).toEqual(accountField({ text: 'Albert' }));
    expect(fittingCounterparty(accountField(), 'Expense account')).toBeNull();
  });
});

describe('appendNotes', () => {
  it('appends after an empty line, once', () => {
    expect(appendNotes('', 'Položky')).toBe('Položky');
    expect(appendNotes('Moje poznámka\n', 'Položky')).toBe('Moje poznámka\n\nPoložky');
    expect(appendNotes('Moje poznámka\n\nPoložky', 'Položky')).toBe('Moje poznámka\n\nPoložky');
    expect(appendNotes('Moje', '  ')).toBe('Moje');
  });
});

describe('withReceipt', () => {
  it('fills the first split and the date, keeping the time', () => {
    const counterparty = accountField({ text: 'Albert', id: '20', type: 'Expense account' });
    const filled = withReceipt(form(), scan(), counterparty, 2);
    expect(filled.date).toBe('2026-12-09');
    expect(filled.time).toBe('14:05');
    const first = filled.splits[0];
    expect(first.amount).toBe('486,50');
    expect(first.description).toBe('Albert');
    expect(first.counterparty).toBe(counterparty);
    expect(first.category).toBe('Potraviny');
    expect(first.notes).toBe('Rohlíky 2× 12,90');
  });

  it('prefers the scan description and keeps what the receipt does not have', () => {
    const base = form({ splits: [splitForm(1, { amount: '10', description: 'Moje', category: 'Jídlo', notes: 'x' })] });
    const filled = withReceipt(base, scan({ total: null, merchant: null, description: null, categoryName: ' ', notes: null, date: null }), null, 2);
    expect(filled).toEqual(base);
    expect(withReceipt(base, scan({ description: 'Nákup' }), null, 2).splits[0].description).toBe('Nákup');
  });

  it('ignores a zero total and fills no counterparty for a transfer', () => {
    const transfer = form({ type: 'TRANSFER' });
    const filled = withReceipt(transfer, scan({ total: new Big(0) }), accountField({ text: 'Albert' }), 2);
    expect(filled.splits[0].amount).toBe('');
    expect(filled.splits[0].counterparty).toEqual(accountField());
  });

  it('keeps other splits and never changes the form it is given', () => {
    const base = form({ splits: [splitForm(1), splitForm(2, { amount: '5' })] });
    const copy = structuredClone(base);
    const filled = withReceipt(base, scan(), null, 2);
    expect(filled.splits[1]).toBe(base.splits[1]);
    expect(base).toEqual(copy);
  });

  it('lists the fields it fills', () => {
    expect(receiptFilledFields(3)).toEqual(['DATE', 'AMOUNT:3', 'DESCRIPTION:3', 'COUNTERPARTY:3', 'CATEGORY:3', 'NOTES:3']);
  });
});

describe('currency and result', () => {
  it('warns about another currency only when both are known', () => {
    expect(receiptCurrencyMismatch('eur', 'CZK')).toBe('EUR');
    expect(receiptCurrencyMismatch('CZK', 'czk')).toBeNull();
    expect(receiptCurrencyMismatch('Kč', 'CZK')).toBeNull();
    expect(receiptCurrencyMismatch('EUR', null)).toBeNull();
  });

  it('cleans the warnings', () => {
    const result = receiptResultOf(scan({ warnings: [' Součet nesedí ', '', 'Součet nesedí'], currencyCode: 'EUR' }), 'CZK');
    expect(result).toEqual({
      warnings: ['Součet nesedí'],
      receiptCurrency: 'EUR',
      accountCurrency: 'CZK',
      canUndo: true,
      source: 'RECEIPT',
      skippedTags: [],
      foreignFilled: false,
    });
  });
});

describe('receiptErrorMessage', () => {
  it('maps the AI errors', () => {
    expect(receiptErrorMessage(new AiError('invalidKey', 'x'))).toBe(t('editor_receipt_error_invalid_key'));
    expect(receiptErrorMessage(new AiError('quotaExceeded', 'x'))).toBe(t('editor_receipt_error_quota'));
    expect(receiptErrorMessage(new AiError('server', 'x', { code: 503 }))).toBe(t('editor_receipt_error_server', 503));
    expect(receiptErrorMessage(new AiError('server', 'x'))).toBe(t('editor_receipt_error_server_unknown'));
    expect(receiptErrorMessage(new AiError('unreadable', 'Není to účtenka.'))).toBe('Není to účtenka.');
    expect(receiptErrorMessage(new AiError('unreadable', ' '))).toBe(t('editor_receipt_error_unreadable'));
  });

  it('lets the AI layer word storage problems', () => {
    expect(receiptErrorMessage(new AiError('storage', 'x'), () => 'prohlížeč')).toBe('prohlížeč');
  });

  it('maps unreadable files and anything else', () => {
    expect(receiptErrorMessage(new ReceiptFileError())).toBe(t('editor_receipt_error_photo'));
    expect(receiptErrorMessage(new Error('boom'))).toBe(t('editor_receipt_error_generic'));
  });
});
