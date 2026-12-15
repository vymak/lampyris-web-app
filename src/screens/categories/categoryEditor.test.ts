import { describe, expect, it } from 'vitest';
import type { Category, Currency } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import {
  MAX_CATEGORY_NAME_LENGTH, categoryFieldErrors, categoryFieldForKey, categoryInputToDraft, isValidCategoryInput, validateCategoryInput,
} from './categoryEditor';
import { categoryToDetail, detailToCategory } from './categoryModels';

const original: Category = { id: '7', name: 'Potraviny', spent: [], earned: [], notes: 'Nákupy', groupId: '1', groupTitle: 'Domácnost' };
const input = (name: string, notes: string, groupTitle: string) => ({ name, notes, groupTitle });

describe('category editor', () => {
  it('accepts valid input', () => {
    expect(validateCategoryInput(input('Potraviny', '', ''))).toEqual({});
    expect(isValidCategoryInput(input('Potraviny', '', ''))).toBe(true);
  });

  it('requires a name of at most 100 characters', () => {
    expect(validateCategoryInput(input(' ', '', '')).name).toBe('nameEmpty');
    expect(validateCategoryInput(input('a'.repeat(MAX_CATEGORY_NAME_LENGTH + 1), '', '')).name).toBe('nameTooLong');
    expect(validateCategoryInput(input('a'.repeat(MAX_CATEGORY_NAME_LENGTH), '', ''))).toEqual({});
  });

  it('limits the group title to 255 characters', () => {
    expect(validateCategoryInput(input('Jídlo', '', 'g'.repeat(256))).group).toBe('groupTooLong');
  });

  it('sends no empty notes or group for a new category', () => {
    const draft = categoryInputToDraft(input('  Jídlo ', ' ', '  '), null);
    expect(draft.name).toBe('Jídlo');
    expect(draft.notes).toBeNull();
    expect(draft.groupTitle).toBeNull();
    expect(categoryInputToDraft(input('Jídlo', '', ' Domácnost '), null).groupTitle).toBe('Domácnost');
  });

  it('keeps line breaks in notes and clears them with an empty string', () => {
    expect(categoryInputToDraft(input('Potraviny', 'Řádek 1\nŘádek 2\n', 'Domácnost'), original).notes).toBe('Řádek 1\nŘádek 2');
    expect(categoryInputToDraft(input('Potraviny', '  ', 'Domácnost'), original).notes).toBe('');
  });

  it('sends the group only when it changed, "" to remove it', () => {
    expect(categoryInputToDraft(input('Potraviny', 'Nákupy', 'Domácnost'), original).groupTitle).toBeNull();
    expect(categoryInputToDraft(input('Potraviny', 'Nákupy', 'Auto'), original).groupTitle).toBe('Auto');
    expect(categoryInputToDraft(input('Potraviny', 'Nákupy', ''), original).groupTitle).toBe('');
    const withoutGroup = { ...original, groupId: null, groupTitle: null };
    expect(categoryInputToDraft(input('Potraviny', 'Nákupy', ''), withoutGroup).groupTitle).toBeNull();
  });

  it('maps server keys to editor fields', () => {
    expect(categoryFieldForKey('name')).toBe('name');
    expect(categoryFieldForKey('notes')).toBe('notes');
    expect(categoryFieldForKey('object_group_title')).toBe('group');
    expect(categoryFieldForKey('object_group_id')).toBe('group');
    expect(categoryFieldForKey('color')).toBeNull();
  });

  it('collects the first server message per field', () => {
    const error = FireflyError.validation('invalid', { name: ['', 'Name taken.', 'other'], 'object_group_title.0': ['Too long.'], color: ['x'] });
    expect(categoryFieldErrors(error)).toEqual({ name: 'Name taken.', group: 'Too long.' });
    expect(categoryFieldErrors(new Error('x'))).toEqual({});
  });

  it('carries notes and group from the detail into the editor', () => {
    const czk: Currency = { id: '1', code: 'CZK', symbol: 'Kč', decimals: 2, name: 'Koruna' };
    const category = detailToCategory(categoryToDetail(original, czk));
    expect(category.notes).toBe('Nákupy');
    expect(category.groupTitle).toBe('Domácnost');
    expect(category.groupId).toBe('1');
  });
});
