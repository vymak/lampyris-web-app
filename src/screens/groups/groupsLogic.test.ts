import { describe, expect, it } from 'vitest';
import type { ObjectGroup } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import { firstNonBlankLine, moveGroup, renameTitleError, sortGroups } from './groupsLogic';
import { groupSuggestions, groupTitleToSend, isNewGroupTitle, validateGroupTitle } from './groupTitle';

const g = (id: string, title: string, order: number): ObjectGroup => ({ id, title, order });
const groups = [g('1', 'Domácnost', 1), g('2', 'Dovolená', 2), g('3', 'Podnikání', 3)];

describe('group titles', () => {
  it('validates blank, too long and duplicate titles', () => {
    expect(validateGroupTitle('   ')).toBe('empty');
    expect(validateGroupTitle('x'.repeat(256))).toBe('tooLong');
    expect(validateGroupTitle(' x'.repeat(10).trim() + 'y'.repeat(200))).toBeNull();
    expect(validateGroupTitle(' Dovolená ', ['Dovolená'])).toBe('duplicate');
    expect(validateGroupTitle('dovolená', ['Dovolená'])).toBeNull();
  });

  it('suggests all groups in order for an empty query, prefix matches first', () => {
    expect(groupSuggestions([groups[2], groups[0], groups[1]], '').map((x) => x.id)).toEqual(['1', '2', '3']);
    expect(groupSuggestions([...groups, g('4', 'Letní dovolená', 0)], 'dov').map((x) => x.id)).toEqual(['2', '4']);
    expect(groupSuggestions(groups, 'xyz')).toEqual([]);
  });

  it('says when saving creates a new group', () => {
    expect(isNewGroupTitle(groups, 'Auto')).toBe(true);
    expect(isNewGroupTitle(groups, ' Dovolená ')).toBe(false);
    expect(isNewGroupTitle(groups, '  ')).toBe(false);
    expect(isNewGroupTitle(null, 'Auto')).toBe(false);
  });

  it('sends only a changed title, "" to remove the group', () => {
    expect(groupTitleToSend(' Auto ', null)).toBe('Auto');
    expect(groupTitleToSend('Auto', 'Auto')).toBeNull();
    expect(groupTitleToSend('', 'Auto')).toBe('');
    expect(groupTitleToSend('', null)).toBeNull();
  });
});

describe('group list', () => {
  it('sorts by order, then title', () => {
    expect(sortGroups([g('a', 'B', 2), g('b', 'A', 2), g('c', 'Z', 1)]).map((x) => x.id)).toEqual(['c', 'b', 'a']);
  });

  it('moves a group by swapping it with its neighbour', () => {
    const up = moveGroup(groups, '2', -1)!;
    expect(up.swapped.map((x) => `${x.id}:${x.order}`)).toEqual(['2:1', '1:2', '3:3']);
    expect(up.newOrder).toBe(1);
    expect(up.group.id).toBe('2');
    const down = moveGroup(groups, '2', 1)!;
    expect(down.swapped.map((x) => `${x.id}:${x.order}`)).toEqual(['1:1', '3:2', '2:3']);
    expect(moveGroup(groups, '1', -1)).toBeNull();
    expect(moveGroup(groups, '3', 1)).toBeNull();
    expect(moveGroup(groups, 'x', 1)).toBeNull();
  });

  it('takes the first non-blank line of notes', () => {
    expect(firstNonBlankLine('\n  \nNákupy\njídla')).toBe('Nákupy');
    expect(firstNonBlankLine(null)).toBeNull();
    expect(firstNonBlankLine('  ')).toBeNull();
  });

  it('finds the server message for the title', () => {
    expect(renameTitleError(FireflyError.validation('x', { 'title.0': ['', 'Taken.'] }))).toBe('Taken.');
    expect(renameTitleError(FireflyError.validation('x', { order: ['Bad.'] }))).toBeNull();
    expect(renameTitleError(new Error('x'))).toBeNull();
  });
});
