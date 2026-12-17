/* The rule matching of the e-mail sync (server/imapRules.mjs: the server picks the messages with it). */
import { describe, expect, it } from 'vitest';
import { extensionOf, globMatches, matchRule, normalizeExtensions, senderMatches, subjectMatches, wantedAttachment } from '../../../../server/imapRules.mjs';

describe('senderMatches', () => {
  it('globs the whole address, ignoring case', () => {
    expect(senderMatches('*@csob.cz', 'Vypisy@CSOB.cz')).toBe(true);
    expect(senderMatches('*@csob.cz', 'x@info.csob.cz')).toBe(false);
    expect(senderMatches('*@*.csob.cz', 'x@info.csob.cz')).toBe(true);
    expect(senderMatches('vypis?@csob.cz', 'vypisy@csob.cz')).toBe(true);
    expect(senderMatches('vypisy@csob.cz', 'vypisy@csob.cz.evil.example')).toBe(false);
    expect(senderMatches('*@csob.cz', 'x@notcsob.cz')).toBe(false);
  });

  it('takes a bare domain as the domain and its subdomains', () => {
    expect(senderMatches('csob.cz', 'a@csob.cz')).toBe(true);
    expect(senderMatches('csob.cz', 'a@info.csob.cz')).toBe(true);
    expect(senderMatches('csob.cz', 'a@xcsob.cz')).toBe(false);
    expect(senderMatches('*.kb.cz', 'a@mail.kb.cz')).toBe(true);
  });

  it('never matches an empty pattern or address, and treats regex characters literally', () => {
    expect(senderMatches('', 'a@csob.cz')).toBe(false);
    expect(senderMatches('*@csob.cz', null)).toBe(false);
    expect(senderMatches('a+b@x.cz', 'a+b@x.cz')).toBe(true);
    expect(senderMatches('a+b@x.cz', 'aab@x.cz')).toBe(false);
  });
});

describe('globMatches', () => {
  it('matches stars and question marks against the whole text', () => {
    expect(globMatches('', '')).toBe(true);
    expect(globMatches('*', '')).toBe(true);
    expect(globMatches('?', '')).toBe(false);
    expect(globMatches('a*', 'a')).toBe(true);
    expect(globMatches('*a', 'ba')).toBe(true);
    expect(globMatches('*a', 'ab')).toBe(false);
    expect(globMatches('a*b*c', 'a-b-b-c')).toBe(true);
    expect(globMatches('a*b*c', 'a-c-b')).toBe(false);
    expect(globMatches('a**b', 'ab')).toBe(true);
    expect(globMatches('a?c', 'abc')).toBe(true);
    expect(globMatches('a?c', 'ac')).toBe(false);
    expect(globMatches('abc', 'abcd')).toBe(false);
    expect(globMatches('*.cz', 'x.cz.example')).toBe(false);
  });

  it('answers at once for a pattern full of stars (regression: as a regular expression it took minutes)', () => {
    const pattern = `${'*a'.repeat(95)}*@bank.cz`;
    const started = Date.now();
    expect(senderMatches(pattern, `${'a'.repeat(300)}@example.org`)).toBe(false);
    expect(senderMatches(pattern, `${'a'.repeat(300)}@bank.cz`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('subjectMatches and matchRule', () => {
  it('compares subjects without case and diacritics', () => {
    expect(subjectMatches('výpis', 'VYPIS z účtu 123')).toBe(true);
    expect(subjectMatches('', 'anything')).toBe(true);
    expect(subjectMatches('měsíční', 'Denní výpis')).toBe(false);
  });

  it('picks the first rule that matches sender and subject', () => {
    const rules = [
      { id: 'kb', from: '*@kb.cz', subject: '' },
      { id: 'csob-monthly', from: '*@csob.cz', subject: 'měsíční' },
      { id: 'csob', from: '*@csob.cz', subject: '' },
    ];
    expect(matchRule(rules, { from: 'v@csob.cz', subject: 'Měsíční výpis' })?.id).toBe('csob-monthly');
    expect(matchRule(rules, { from: 'v@csob.cz', subject: 'Denní výpis' })?.id).toBe('csob');
    expect(matchRule(rules, { from: 'v@fio.cz', subject: 'Výpis' })).toBeNull();
  });
});

describe('attachments', () => {
  it('reads extensions and normalises the rule list', () => {
    expect(extensionOf('Výpis.GPC')).toBe('gpc');
    expect(extensionOf('archiv.tar.gz')).toBe('gz');
    expect(extensionOf('.hidden')).toBe('');
    expect(extensionOf('bez-pripony')).toBe('');
    expect(normalizeExtensions(['.CSV', 'xml', 'csv', '', 'x y', 'gpc'])).toEqual(['csv', 'xml', 'gpc']);
  });

  it('fetches the rule extensions and every ZIP, nothing else', () => {
    expect(wantedAttachment('vypis.gpc', ['gpc'])).toBe(true);
    expect(wantedAttachment('vypis.ZIP', ['gpc'])).toBe(true);
    expect(wantedAttachment('podminky.pdf', ['gpc', 'csv'])).toBe(false);
  });
});
