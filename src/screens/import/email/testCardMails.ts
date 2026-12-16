/* Synthetic ČSOB card payment e-mails for the tests (made-up account, card and limits). */
export interface CardMailPayment {
  /** "15.12.2026 17:02:05" */
  at: string;
  amount: string;
  blocked?: string;
  place: string;
}

const FOOTER = [
  'V internetovém bankovnictví (Nastavení>Moje info>Karty) si můžete tyto zprávy odhlásit nebo změnit e-mail, na který vám budou chodit.',
  'V případě dotazů, týkajících se Vaší platební karty, kontaktujte prosím Klientské centrum ČSOB na telefonním čísle 495 300 300.',
];
const fields = (p: CardMailPayment, account: string): [string, string][] => [
  ['Částka transakce', p.amount],
  ['Částka blokace', p.blocked ?? p.amount],
  ['Místo', p.place],
  ['Číslo karty', '*1234'],
  ['Účet ke kartě', account],
  ['Zbývající částka do celkového limitu', '98 765,43 CZK'],
];
const sentence = (p: CardMailPayment) => `dne ${p.at} byla autorizována transakce platební kartou.`;

export function cardMailText(payments: CardMailPayment[], account = '2801234567/2010'): string {
  const blocks = payments.map((p) => [sentence(p), 'Parametry transakce', ...fields(p, account).map(([k, v]) => `${k}\t${v}`), ...FOOTER].join('\n\n'));
  return ['CSOB', 'Dobrý den,', ...blocks, 'Přejeme příjemný den.', 'Vaše ČSOB'].join('\n\n');
}

export function cardMailHtml(payments: CardMailPayment[], account = '2801234567/2010'): string {
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/>/g, '&gt;').replace(/(\d) (\d)/g, '$1&nbsp;$2').replace(/á/g, '&aacute;').replace(/č/g, '&#269;');
  const blocks = payments.map(
    (p) => `<p>${escape(sentence(p)).replace(p.at, `<b>${p.at}</b>`)}</p><hr><h3>Parametry transakce</h3>
<table>${fields(p, account).map(([k, v]) => `<tr>\n  <td class="l">${escape(k)}</td>\n  <td>${escape(v)}</td></tr>`).join('')}</table><hr>${FOOTER.map((f) => `<p>${escape(f)}</p>`).join('')}`,
  );
  return `<!DOCTYPE html><html><head><title>Moje info</title><style>td { color: red; } /* Částka transakce */</style></head><body><!-- dne 1.1.2026 --><p>Dobrý den,</p>${blocks.join('')}<p>Vaše ČSOB</p></body></html>`;
}
