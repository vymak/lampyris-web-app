/*
 * Every web-only text exists in both languages with the same placeholders (Android: TranslationsTest).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from './strings.en.json';
import cs from './strings.cs.json';

const placeholders = (s: string) => [...s.matchAll(/%(\d+\$)?[sd]/g)].map((m) => m[0]).sort();

function webPairs(): [string, Record<string, string>, Record<string, string>][] {
  const dir = join(__dirname, 'web');
  const pairs: [string, Record<string, string>, Record<string, string>][] = [
    ['web', JSON.parse(readFileSync(join(__dirname, 'web.en.json'), 'utf8')), JSON.parse(readFileSync(join(__dirname, 'web.cs.json'), 'utf8'))],
  ];
  let files: string[] = [];
  try {
    files = readdirSync(dir);
  } catch {
    files = [];
  }
  for (const f of files.filter((x) => x.endsWith('.en.json'))) {
    const base = f.slice(0, -'.en.json'.length);
    const csFile = join(dir, `${base}.cs.json`);
    pairs.push([base, JSON.parse(readFileSync(join(dir, f), 'utf8')), JSON.parse(readFileSync(csFile, 'utf8'))]);
  }
  return pairs;
}

describe('translations', () => {
  it('imported Android texts have both languages', () => {
    expect(Object.keys(cs.strings).sort()).toEqual(Object.keys(en.strings).sort());
  });

  for (const [name, enTexts, csTexts] of webPairs()) {
    it(`${name}: same keys and placeholders in both languages`, () => {
      expect(Object.keys(csTexts).sort()).toEqual(Object.keys(enTexts).sort());
      for (const key of Object.keys(enTexts)) {
        expect(placeholders(csTexts[key]), key).toEqual(placeholders(enTexts[key]));
        expect(key in en.strings, `${key} must not shadow an Android text`).toBe(false);
      }
    });
  }
});
