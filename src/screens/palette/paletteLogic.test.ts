import { describe, expect, it } from 'vitest';
import {
  fold, foldWithMap, groupJump, highlightParts, matchItem, orderGroups, pushRecent, queryTokens, rankItems, searchesTransactions,
} from './paletteLogic';

describe('fold', () => {
  it('drops diacritics and case', () => {
    expect(fold('Účty a ŽLUŤOUČKÝ kůň')).toBe('ucty a zlutoucky kun');
    expect(queryTokens('  Zábava  pRÁCE ')).toEqual(['zabava', 'prace']);
  });

  it('maps folded characters back to the original', () => {
    const { folded, map } = foldWithMap('Čaj ø');
    expect(folded).toBe('caj ø');
    expect(map).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('matchItem', () => {
  it('ignores diacritics and case and highlights the original text', () => {
    const m = matchItem('zabava', 'Zábava')!;
    expect(m.score).toBe(100);
    expect(highlightParts('Zábava', m.ranges)).toEqual([{ text: 'Zábava', mark: true }]);
    const u = matchItem('ucet', 'Běžný účet')!;
    expect(highlightParts('Běžný účet', u.ranges)).toEqual([
      { text: 'Běžný ', mark: false },
      { text: 'účet', mark: true },
    ]);
  });

  it('scores exact > prefix > word start > inside', () => {
    const score = (q: string, title: string) => matchItem(q, title)?.score ?? null;
    expect(score('potraviny', 'Potraviny')).toBeGreaterThan(score('potr', 'Potraviny')!);
    expect(score('potr', 'Potraviny')).toBeGreaterThan(score('ucet', 'Spořicí účet')!);
    expect(score('ucet', 'Spořicí účet')).toBeGreaterThan(score('cet', 'Spořicí účet')!);
    expect(score('xyz', 'Potraviny')).toBeNull();
  });

  it('needs every word, in the title or the keywords', () => {
    expect(matchItem('bezny 4567', 'Běžný účet', ['CZ11 0800 0000 0012 3456 4567'])).not.toBeNull();
    expect(matchItem('bezny 9999', 'Běžný účet', ['CZ11 0800 0000 0012 3456 4567'])).toBeNull();
    // Keyword-only matches rank below title matches and are not highlighted.
    const k = matchItem('4567', 'Běžný účet', ['CZ11 4567'])!;
    expect(k.ranges).toEqual([]);
    expect(k.score).toBeLessThan(matchItem('bezny', 'Běžný účet')!.score);
  });

  it('prefers the words in the typed order', () => {
    expect(matchItem('novy vydaj', 'Nový výdaj')!.score).toBeGreaterThan(matchItem('vydaj novy', 'Nový výdaj')!.score);
  });

  it('matches everything with an empty query', () => {
    expect(matchItem('  ', 'Cokoliv')).toEqual({ score: 0, ranges: [] });
  });

  it('merges overlapping highlights', () => {
    const m = matchItem('kart karta', 'Kreditní karta')!;
    expect(m.ranges).toEqual([[9, 14]]);
  });
});

describe('rankItems', () => {
  const items = [
    { title: 'Spořicí účet' },
    { title: 'Účty' },
    { title: 'Běžný účet' },
    { title: 'Zábava' },
    { title: 'Starý účet', boost: -30 },
  ];

  it('ranks the best first and drops what does not match', () => {
    expect(rankItems('uc', items).map((r) => r.item.title)).toEqual(['Účty', 'Běžný účet', 'Spořicí účet', 'Starý účet']);
    expect(rankItems('uc', items, 2)).toHaveLength(2);
  });

  it('keeps the given order for an empty query', () => {
    expect(rankItems('', items).map((r) => r.item.title)).toEqual(items.map((i) => i.title));
  });
});

describe('orderGroups', () => {
  it('orders groups by their best result and drops empty ones', () => {
    const groups = [
      { key: 'actions', best: 40, items: [1] },
      { key: 'accounts', best: 100, items: [1] },
      { key: 'tags', best: 100, items: [] },
      { key: 'categories', best: 100, items: [1] },
    ];
    expect(orderGroups(groups).map((g) => g.key)).toEqual(['accounts', 'categories', 'actions']);
  });
});

describe('pushRecent', () => {
  it('moves an entry to the front without duplicates and keeps the limit', () => {
    const list = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(pushRecent(list, { key: 'b' }).map((e) => e.key)).toEqual(['b', 'a', 'c']);
    expect(pushRecent(list, { key: 'd' }, 3).map((e) => e.key)).toEqual(['d', 'a', 'b']);
  });
});

describe('groupJump', () => {
  it('jumps to the next or previous group and wraps around', () => {
    const starts = [0, 3, 5];
    expect(groupJump(starts, 1, false)).toBe(3);
    expect(groupJump(starts, 4, false)).toBe(5);
    expect(groupJump(starts, 6, false)).toBe(0);
    expect(groupJump(starts, 4, true)).toBe(0);
    expect(groupJump(starts, 0, true)).toBe(5);
    expect(groupJump([], 0, false)).toBe(-1);
  });
});

describe('searchesTransactions', () => {
  it('needs two characters', () => {
    expect(searchesTransactions(' a ')).toBe(false);
    expect(searchesTransactions('ab')).toBe(true);
  });
});
