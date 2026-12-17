import { describe, expect, it } from 'vitest';
import { MAX_HEADERS, cleanHeaders, headerProblems } from './customHeaders';

const h = (name: string, value: string) => ({ name, value });

describe('custom headers', () => {
  it('accepts Cloudflare Access tokens and ignores blank rows', () => {
    const rows = [h('CF-Access-Client-Id', 'abc.access'), h('', ''), h(' CF-Access-Client-Secret ', ' secret ')];
    expect(headerProblems(rows).size).toBe(0);
    expect(cleanHeaders(rows)).toEqual([h('CF-Access-Client-Id', 'abc.access'), h('CF-Access-Client-Secret', 'secret')]);
  });

  it('reports one problem per row', () => {
    const problems = headerProblems([
      h('', 'x'),
      h('Bad Name', 'x'),
      h('Authorization', 'x'),
      h('X-Lampyris-Server', 'x'),
      h('X-Gate', 'x'),
    ]);
    expect([...problems.entries()]).toEqual([
      [0, 'NAME_MISSING'],
      [1, 'NAME_INVALID'],
      [2, 'NAME_RESERVED'],
      [3, 'NAME_RESERVED'],
    ]);
    // Headers a server believes only from its own reverse proxy: the web server would drop them.
    expect(headerProblems([h('X-Forwarded-For', '127.0.0.1'), h('X-Real-IP', '127.0.0.1')]).size).toBe(2);
  });

  it('finds duplicates, missing and invalid values', () => {
    const problems = headerProblems([h('X-Gate', 'a'), h('x-gate', 'b'), h('X-Other', ''), h('X-Third', 'line\nbreak'), h('X-Nbsp', 'a b')]);
    expect(problems.get(1)).toBe('NAME_DUPLICATE');
    expect(problems.get(2)).toBe('VALUE_MISSING');
    expect(problems.get(3)).toBe('VALUE_INVALID');
    expect(problems.get(4)).toBe('VALUE_INVALID');
    expect(problems.has(0)).toBe(false);
  });

  it('allows at most five headers', () => {
    const rows = Array.from({ length: MAX_HEADERS + 1 }, (_, i) => h(`X-H${i}`, 'v'));
    expect([...headerProblems(rows).entries()]).toEqual([[MAX_HEADERS, 'TOO_MANY']]);
  });
});
