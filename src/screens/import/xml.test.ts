/* The XML reader of the statement import (xml.ts): attributes, entities, and inputs made to stall it. */
import { describe, expect, it } from 'vitest';
import { parseXml } from './xml';

describe('parseXml', () => {
  it('reads attributes in both kinds of quotes, with spaces around "=", and skips what is none', () => {
    const el = parseXml(`<a:Amt Ccy="CZK" xmlns:a = 'urn:x' flag b=c note = "1 &lt; 2" d='x"y'>5</a:Amt>`);
    expect(el.name).toBe('Amt');
    expect(el.attributes).toEqual({ Ccy: 'CZK', a: 'urn:x', note: '1 < 2', d: 'x"y' });
    expect(el.text).toBe('5');
    expect(parseXml('<a x="1"y="2"/>').attributes).toEqual({ x: '1', y: '2' });
    // A quote that never ends is an unclosed tag, as before.
    expect(() => parseXml('<a x="1/>')).toThrow('Unclosed start tag');
  });

  it('decodes only the entities of XML and valid character references', () => {
    expect(parseXml('<a>&amp;&lt;&#x10D;&#269;</a>').text).toBe('&<čč');
    expect(parseXml('<a>&constructor;&toString;&nbsp;</a>').text).toBe('&constructor;&toString;&nbsp;');
    expect(parseXml('<a>&#9999999;&#x110000;</a>').text).toBe('&#9999999;&#x110000;');
  });

  it('reads a start tag of a megabyte at once (regression: hours as a regular expression)', () => {
    const started = Date.now();
    expect(parseXml(`<a ${'b'.repeat(1_000_000)}>x</a>`).attributes).toEqual({});
    expect(parseXml(`<a ${'b = '.repeat(250_000)}>x</a>`).text).toBe('x');
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
