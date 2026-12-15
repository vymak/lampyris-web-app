import { beforeAll, describe, expect, it } from 'vitest';
import type { Tag } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { setLanguageForTests } from '@/i18n/i18n';
import { filterTags, searchKey, sortTags, tagFieldErrors, tagFieldForKey, tagInputToDraft, validateTagInput } from './tagLogic';

const tag = (id: string, name: string, description: string | null = null): Tag => ({ id, name, description, date: null });

describe('tag list', () => {
  beforeAll(() => setLanguageForTests('cs'));

  it('sorts by Czech collation and drops duplicate ids', () => {
    const sorted = sortTags([tag('1', 'Zahrada'), tag('2', 'čaj'), tag('3', 'Auto'), tag('2', 'čaj'), tag('4', 'Chata'), tag('5', 'Cesta')]);
    expect(sorted.map((t) => t.name)).toEqual(['Auto', 'Cesta', 'čaj', 'Chata', 'Zahrada']);
  });

  it('search key ignores case, diacritics and extra spaces', () => {
    expect(searchKey('  Dovolená   ŘÍJEN ')).toBe('dovolena rijen');
  });

  it('filters by every word in name or description', () => {
    const tags = [tag('1', 'Dovolená', 'Chorvatsko 2026'), tag('2', 'Daně', 'odečitatelné'), tag('3', 'Dovolená hory')];
    expect(filterTags(tags, 'dovolena').map((t) => t.id)).toEqual(['1', '3']);
    expect(filterTags(tags, 'dovolena chorvatsko').map((t) => t.id)).toEqual(['1']);
    expect(filterTags(tags, 'ODECITATELNE').map((t) => t.id)).toEqual(['2']);
    expect(filterTags(tags, '   ')).toBe(tags);
  });
});

describe('tag editor', () => {
  it('validates name, description and date', () => {
    expect(validateTagInput({ name: '  ', description: '', date: null })).toEqual({ name: 'nameEmpty' });
    expect(validateTagInput({ name: 'x'.repeat(1025), description: '', date: null })).toEqual({ name: 'nameTooLong' });
    expect(validateTagInput({ name: 'A', description: 'y'.repeat(32769), date: null })).toEqual({ description: 'descriptionTooLong' });
    expect(validateTagInput({ name: 'A', description: '', date: '1970-01-02' })).toEqual({ date: 'dateOutOfRange' });
    expect(validateTagInput({ name: 'A', description: '', date: '2038-01-17' })).toEqual({ date: 'dateOutOfRange' });
    expect(validateTagInput({ name: 'A', description: '', date: '1970-01-03' })).toEqual({});
    expect(validateTagInput({ name: 'A', description: '', date: '2038-01-16' })).toEqual({});
  });

  it('builds the draft: new tags send no empty description, edits send "" to clear', () => {
    expect(tagInputToDraft({ name: ' Auto ', description: '  ', date: null }, true)).toEqual({ name: 'Auto', description: null, date: null });
    expect(tagInputToDraft({ name: 'Auto', description: '', date: '2026-12-01' }, false)).toEqual({ name: 'Auto', description: '', date: '2026-12-01' });
    expect(tagInputToDraft({ name: 'Auto', description: 'a\nb ', date: null }, true).description).toBe('a b');
  });

  it('maps server keys to fields', () => {
    expect(tagFieldForKey('tag')).toBe('name');
    expect(tagFieldForKey('name')).toBe('name');
    expect(tagFieldForKey('description.0')).toBe('description');
    expect(tagFieldForKey('date')).toBe('date');
    expect(tagFieldForKey('other')).toBeNull();
  });

  it('collects the first message per field of a 422', () => {
    const e = FireflyError.validation('invalid', { tag: ['', 'The tag must be unique.'], 'tag.x': ['second'], foo: ['x'] });
    expect(tagFieldErrors(e)).toEqual({ name: 'The tag must be unique.' });
    expect(tagFieldErrors(new Error('x'))).toEqual({});
  });
});
