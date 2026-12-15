import { describe, expect, it } from 'vitest';
import { NBSP } from '@/format/money';
import { chatMarkdown, type MdLine } from './chatMarkdown';

/** The visible text, lines joined with \n; NBSP shown as "~" for readable expectations. */
const plain = (lines: MdLine[]) => lines.map((l) => l.map((s) => s.text).join('')).join('\n').replaceAll(NBSP, '~');

describe('chatMarkdown', () => {
  it('bold, italics and code lose their markers', () => {
    const lines = chatMarkdown('Celkem **1 234 Kč**, z toho *jídlo* a `kód`.');
    expect(plain(lines)).toBe('Celkem 1~234~Kč, z toho jídlo a kód.');
    const spans = lines[0] ?? [];
    expect(spans.filter((s) => s.bold).map((s) => s.text)).toEqual([`1${NBSP}234${NBSP}Kč`]);
    expect(spans.filter((s) => s.italic).map((s) => s.text)).toEqual(['jídlo']);
  });

  it('supports __bold__ and italics inside bold', () => {
    const spans = chatMarkdown('__Pozor__ a **velmi *důležité* věc**')[0] ?? [];
    expect(spans).toEqual([
      { text: 'Pozor', bold: true },
      { text: ' a ' },
      { text: 'velmi ', bold: true },
      { text: 'důležité', bold: true, italic: true },
      { text: ' věc', bold: true },
    ]);
  });

  it('bullets and headings', () => {
    const lines = chatMarkdown('## Výdaje\n- Potraviny: **6 230 Kč**\n* Doprava\n  - vnořená\n1. první');
    expect(plain(lines)).toBe('Výdaje\n•  Potraviny: 6~230~Kč\n•  Doprava\n  •  vnořená\n1. první');
    expect(lines[0]).toEqual([{ text: 'Výdaje', bold: true }]);
    expect(lines[1]?.[0]).toEqual({ text: '•  Potraviny: ' });
  });

  it('a heading drops its closing hashes', () => {
    expect(chatMarkdown('# Shrnutí ##')).toEqual([[{ text: 'Shrnutí', bold: true }]]);
  });

  it('unmatched markers and arithmetic stay as they are', () => {
    expect(plain(chatMarkdown('2 * 3 = 6 a **nedokončené'))).toBe('2 * 3 = 6 a **nedokončené');
    expect(plain(chatMarkdown('cena *bez konce'))).toBe('cena *bez konce');
    expect(plain(chatMarkdown('prázdné `` a ****'))).toBe('prázdné `` a ****');
  });

  it('amounts do not break across lines', () => {
    expect(plain(chatMarkdown('Celkem 149 391,20 Kč'))).toBe('Celkem 149~391,20~Kč');
    expect(plain(chatMarkdown('1 234 567,00 € a 12 EUR'))).toBe('1~234~567,00~€ a 12~EUR');
    expect(plain(chatMarkdown('Total 1,234.56 Kč, 45 %'))).toBe('Total 1,234.56~Kč, 45~%');
    expect(plain(chatMarkdown('Paid $ and 5 $'))).toBe('Paid $ and 5~$');
  });

  it('ordinary spaces after numbers stay', () => {
    // Not a three-digit group, not a currency: "3 položky", "12 transakcí", "v roce 2026 jste".
    expect(plain(chatMarkdown('3 položky, 12 transakcí, v roce 2026 jste'))).toBe('3 položky, 12 transakcí, v roce 2026 jste');
    // A three-letter word that is not upper case is not a currency code; neither is a longer upper-case word.
    expect(plain(chatMarkdown('5 dní'))).toBe('5 dní');
    expect(plain(chatMarkdown('5 ATMS'))).toBe('5 ATMS');
  });

  it('keeps empty lines and normalises CRLF', () => {
    expect(chatMarkdown('a\r\n\r\nb')).toEqual([[{ text: 'a' }], [], [{ text: 'b' }]]);
  });
});
