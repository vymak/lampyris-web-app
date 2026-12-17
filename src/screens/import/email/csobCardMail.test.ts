/* Card payments from the text of ČSOB e-mails, without the AI. */
import { beforeEach, describe, expect, it } from 'vitest';
import { setLanguageForTests } from '@/i18n/i18n';
import { mailText, parseCsobCardMail } from './csobCardMail';
import { cardMailHtml, cardMailText, type CardMailPayment } from './testCardMails';

beforeEach(() => setLanguageForTests('cs'));

const TWO: CardMailPayment[] = [
  { at: '15.12.2026 17:02:05', amount: '294,00 CZK', place: 'McDonalds 20300102 Praha 9 CZ' },
  { at: '15.12.2026 17:07:27', amount: '1 067,15 CZK', place: 'MCDONALDS GALERIE HARF PRAHA 9 CZ' },
];
const text = (t: string) => ({ html: false, text: t });

describe('parseCsobCardMail', () => {
  it.each([
    ['plain text', text(cardMailText(TWO))],
    ['HTML', { html: true, text: cardMailHtml(TWO) }],
  ])('reads every payment of one e-mail (%s)', (_name, body) => {
    const statements = parseCsobCardMail(body);
    expect(statements).toHaveLength(1);
    const [s] = statements;
    expect([s.accountNumber, s.currency, s.start, s.end]).toEqual(['2801234567/2010', 'CZK', '2026-12-15', '2026-12-15']);
    expect(s.rows.map((r) => [r.index, r.date, r.amount.toString(), r.description, r.cardStamp, r.externalId, r.notes])).toEqual([
      [0, '2026-12-15', '-294', TWO[0].place, '15.12.2026 17:02:05', null, 'Platba kartou *1234 | Autorizace 15.12.2026 17:02:05'],
      [1, '2026-12-15', '-1067.15', TWO[1].place, '15.12.2026 17:07:27', null, 'Platba kartou *1234 | Autorizace 15.12.2026 17:07:27'],
    ]);
  });

  it('reads many payments and keeps equal ones apart', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ at: `5.12.2026 8:${String(i).padStart(2, '0')}:00`, amount: '45,00 CZK', place: 'Kavárna' }));
    const rows = parseCsobCardMail(text(cardMailText(many)))[0].rows;
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map((r) => r.cardStamp)).size).toBe(12);
    expect(rows[0].cardStamp).toBe('05.12.2026 08:00:00');
  });

  it('books a foreign payment in the account currency', () => {
    const [s] = parseCsobCardMail(text(cardMailText([{ at: '14.12.2026 10:00:00', amount: '12,50 EUR', blocked: '309,38 CZK', place: 'Cafe Wien AT' }])));
    const [r] = s.rows;
    expect([r.amount.toString(), r.currency, r.foreignAmount?.toString(), r.foreignCurrency]).toEqual(['-309.38', 'CZK', '12.5', 'EUR']);
  });

  it('finds nothing in other e-mails and refuses what it does not know', () => {
    expect(parseCsobCardMail(text('Dobrý den, svůj výpis číslo 12 s pohyby za období 1.12.2026 až 15.12.2026 najdete v příloze.'))).toEqual([]);
    const refused = cardMailText(TWO).replace('17:07:27 byla autorizována', '17:07:27 byla zamítnuta');
    expect(() => parseCsobCardMail(text(refused))).toThrow('Zpráva č. 2');
    expect(() => parseCsobCardMail(text(cardMailText(TWO).replace('294,00 CZK', 'neznámá')))).toThrow('Platbu č. 1');
    expect(() => parseCsobCardMail(text(cardMailText([{ ...TWO[0], at: '31.2.2026 17:02:05' }])))).toThrow('Platbu č. 1');
    expect(() => parseCsobCardMail(text('Platba proběhla. Částka transakce 10,00 CZK'))).toThrow('Zpráva č. 1');
  });

  it('decodes entities and drops markup', () => {
    expect(mailText({ html: true, text: '<p>Z&aacute;kazn&iacute;k &ccaron;&#x10D; &amp; <b>1</b>2<br>x</p><script>alert(1)</script>' })).toBe('Zákazník čč & 12 x');
  });

  it('drops comments and hidden elements, and leaves an opening without its end alone', () => {
    const html = (text: string) => mailText({ html: true, text });
    expect(html('a<!-- x -->b<!---->c')).toBe('a b c');
    expect(html('<HEAD><title>T</title><style>p{}</style></HEAD >a<STYLE type="x">b</style\n>c')).toBe('a c');
    expect(html('1<span class="x">2</span>3 <td>4</td>5')).toBe('123 4 5');
    // No end: the text stays (only what looks like a tag goes).
    expect(html('a <!-- b')).toBe('a <!-- b');
    expect(html('a <style>b')).toBe('a b');
    expect(html('2 < 3 a 5 > 4')).toBe('2 4');
    expect(html('2 < 3')).toBe('2 < 3');
  });

  it('reads a hostile megabyte at once (regression: each of these took minutes as a regular expression)', () => {
    const started = Date.now();
    for (const piece of ['<!--', '<style ', '<b ', '<', '&amp']) mailText({ html: true, text: piece.repeat(Math.ceil(1_000_000 / piece.length)) });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
