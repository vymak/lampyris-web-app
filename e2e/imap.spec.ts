/*
 * E-mail statement sync against a real IMAP server: GreenMail in Docker (tools/e2e-docker.sh), the app in Demo mode on
 * the IMAP-enabled web server (port 8097, see playwright.config.ts). The IMAP endpoints check a Firefly III token
 * against FIREFLY_URL; the demo has none, so the test adds one to the browser's /imap requests and a fake Firefly III
 * (e2e/fakeFirefly.mjs) accepts it. Every test uses its own GreenMail user; never a real mailbox.
 *
 * Covered: settings (mailbox, connection test with a wrong and a right password, rules, encrypted storage); sync →
 * review → import → acknowledge (keyword set on the server, the next sync finds nothing new), a broken attachment
 * reported without blocking the others, skipping an e-mail; no e-mail sync on plain http (not a secure context), and
 * the endpoints refusing plain http from another address; the default server (IMAP off) shows nothing of it.
 */
import { test as base, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { go, txRow } from './demo';
import { fakeCategories, presetAi } from './fakeGemini';
import { camt053Xml, csobCsv, encodeCp1250, encodeUtf8, gpcFile } from '../src/screens/import/testStatements';
import { cardMailHtml } from '../src/screens/import/email/testCardMails';
import { appendMails, buildMail, createGreenmailUser, flagsByMessageId, zipOf, type MailboxAccess } from '../src/test/imapMail';

const GREENMAIL = process.env.GREENMAIL_HOST ?? '';
const BASE = 'http://localhost:8097';
const TOKEN = 'Bearer e2e-imap-token';
const PASSWORD = 'e2e-Mail-Heslo-42';
const KEYWORD = '$LampyrisImported';

// Failed /imap requests (a wrong password in the test) are logged by Chromium as "Failed to load resource", and on
// plain http it warns that the server's Cross-Origin-Opener-Policy header is ignored; anything else on the console
// still fails the test.
const BROWSER_NOISE = /Failed to load resource|Cross-Origin-Opener-Policy header has been ignored/;
const test = base.extend<{ errorWatch: void }>({
  errorWatch: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !BROWSER_NOISE.test(m.text())) errors.push(`console: ${m.text()}`);
      });
      await use();
      expect(errors, errors.join('\n')).toEqual([]);
    },
    { auto: true },
  ],
});

test.skip(!GREENMAIL, 'needs GreenMail (tools/e2e-docker.sh)');
test.use({ baseURL: BASE });

const access = (user: string): MailboxAccess => ({ host: GREENMAIL, port: 3993, user, password: PASSWORD, ca: readFileSync(process.env.NODE_EXTRA_CA_CERTS ?? '.greenmail/ca.pem') });

test.beforeAll(async () => {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://${GREENMAIL}:8080/api/service/readiness`)).ok) return;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('GreenMail is not ready');
});

async function newMailbox(name: string): Promise<string> {
  const user = `${name}-${Date.now().toString(36)}@example.test`;
  await createGreenmailUser(`http://${GREENMAIL}:8080`, user, PASSWORD);
  return user;
}

/** The browser's /imap requests carry the test's Firefly III token (the demo has none). */
async function withToken(page: Page) {
  await page.route('**/imap/**', (route) => route.continue({ headers: { ...route.request().headers(), authorization: TOKEN } }));
}

async function openDemoAt(page: Page, url: string) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('lampyris.settings')) localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'demo' }));
  });
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
}

/** A stored mailbox (the password in the app's unencrypted format, so the test needs no WebCrypto key). */
async function presetMailbox(page: Page, user: string, rules: object[] = [{ id: 'csob', from: '*@csob.cz', subject: '', folder: 'INBOX', extensions: ['gpc', 'xml', 'csv'], hasZipPassword: false }]) {
  const secret = JSON.stringify({ plain: Buffer.from(JSON.stringify({ password: PASSWORD, zipPasswords: {} }), 'utf8').toString('base64') });
  const setup = {
    mailbox: { preset: 'custom', host: GREENMAIL, port: 3993, security: 'tls', user, markSeen: false, moveTo: null, sinceDays: 90 },
    rules,
    keywords: null,
    folders: ['INBOX'],
    secret,
  };
  await page.addInitScript((value) => {
    if (!localStorage.getItem('lampyris.imap')) localStorage.setItem('lampyris.imap', value);
  }, JSON.stringify(setup));
}

function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return null;
}

const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

test('the mailbox is set up in Settings: wrong password, connection test, rules, encrypted storage', async ({ page }) => {
  const user = await newMailbox('settings');
  await withToken(page);
  await openDemoAt(page, '/settings');
  await expect(page.getByRole('heading', { name: 'E-mailové výpisy', level: 2 })).toBeVisible();
  await page.getByRole('button', { name: /^Nastavit e-mailovou schránku/ }).click();

  const sheet = page.getByRole('dialog', { name: 'E-mailová schránka' });
  await sheet.getByLabel('Poskytovatel').selectOption('custom');
  await sheet.getByLabel('Server IMAP').fill(GREENMAIL);
  await sheet.getByLabel('Port').fill('3993');
  await sheet.getByLabel('Uživatel (e-mailová adresa)').fill(user);
  await sheet.getByLabel('Heslo aplikace').fill('spatne-heslo');
  await sheet.getByRole('button', { name: 'Vyzkoušet připojení' }).click();
  await expect(sheet.getByText('Přihlášení k e-mailu se nezdařilo.', { exact: false })).toBeVisible();

  await sheet.getByLabel('Heslo aplikace').fill(PASSWORD);
  await sheet.getByRole('button', { name: 'Zobrazit heslo' }).click();
  await expect(sheet.getByLabel('Heslo aplikace')).toHaveAttribute('type', 'text');
  await sheet.getByRole('button', { name: 'Vyzkoušet připojení' }).click();
  await expect(sheet.getByText('Připojení funguje.', { exact: false })).toBeVisible();
  await expect(sheet.getByText(`příznak ${KEYWORD}`, { exact: false })).toBeVisible();
  await sheet.getByRole('button', { name: 'Uložit' }).click();
  await expect(sheet).toBeHidden();
  const main = page.getByRole('main');
  await expect(main).toContainText(`${user} · ${GREENMAIL}:3993`);

  await page.getByRole('button', { name: /^Pravidla pro banky/ }).click();
  const rules = page.getByRole('dialog', { name: 'Pravidla pro banky' });
  await rules.getByLabel('Odesílatel').fill('*@csob.cz');
  await expect(rules.getByLabel('Složka')).toHaveValue('INBOX');
  await expect(rules.getByRole('button', { name: 'GPC' })).toHaveAttribute('aria-pressed', 'true');
  await rules.getByRole('button', { name: 'Uložit' }).click();
  await expect(rules).toBeHidden();
  await expect(main).toContainText('Pravidel: 1');

  // Stored encrypted: neither the password nor the unencrypted format is in localStorage.
  const stored = await page.evaluate(() => localStorage.getItem('lampyris.imap'));
  expect(stored).not.toContain(PASSWORD);
  expect(stored).not.toContain('"plain"');

  // After a reload the encrypted password still works: an empty mailbox syncs to "nothing new".
  await page.reload();
  await go(page, '/import');
  await page.getByRole('button', { name: 'Synchronizovat z e-mailu' }).click();
  await expect(page.getByText('V e-mailu nejsou žádné nové výpisy.')).toBeVisible({ timeout: 30_000 });
});

test('sync → review → import → the e-mails are marked; a broken attachment is reported and kept', async ({ page }, testInfo) => {
  const user = await newMailbox(`sync-${testInfo.project.name}`);
  const CARD = 'E2E-IMAP Papírnictví Kos';
  const DEPOSIT = 'E2E-IMAP vrácení přeplatku';
  const CAFE = 'E2E-IMAP Kavárna Na Nábřeží';
  const csv = csobCsv({
    account: '2801234567/2010',
    rows: [
      { date: day, amount: '-143.70', id: 'E2E-IMAP-1', operation: 'Platba kartou', place: CARD },
      { date: day, amount: '1207.00', counterpartyAccount: '19-2000145399/0800', counterpartyName: DEPOSIT, id: 'E2E-IMAP-2', operation: 'Příchozí úhrada' },
    ],
  });
  const camt = camt053Xml({ iban: 'CZ1120100000002801234567', from: day, to: day, statements: [[{ date: day, amount: '-96.00', id: 'E2E-IMAP-3', counterpartyName: CAFE, operation: 'Platba kartou' }]] });
  const gpc = gpcFile({ account: '2801234567', name: 'DEMO', statements: [{ number: 1, date: day, opening: '0', items: [{ date: day, amount: '-1.00', document: '1' }] }] });
  const broken = gpc.replace(/\r\n075(.{57})1/, (_m, middle: string) => `\r\n075${middle}3`);
  await appendMails(access(user), [
    buildMail({ from: 'ČSOB <vypisy@csob.cz>', subject: 'Výpis CSV', messageId: 'e2e-csv@test', attachments: [{ name: 'vypis.csv', content: encodeCp1250(csv), type: 'text/csv' }] }),
    buildMail({ from: 'vypisy@csob.cz', subject: 'Výpis ZIP', messageId: 'e2e-zip@test', attachments: [{ name: 'vypis.zip', content: zipOf([{ name: 'camt053.xml', content: encodeUtf8(camt) }, { name: 'info.pdf', content: '%PDF' }]) }] }),
    buildMail({ from: 'vypisy@csob.cz', subject: 'Výpis rozbitý', messageId: 'e2e-broken@test', attachments: [{ name: 'vypis.gpc', content: encodeCp1250(broken) }] }),
    buildMail({ from: 'newsletter@example.test', subject: 'Novinky', messageId: 'e2e-other@test', attachments: [{ name: 'akce.csv', content: 'a;b' }] }),
  ]);
  await withToken(page);
  await presetMailbox(page, user);
  await openDemoAt(page, '/import');

  await page.getByRole('button', { name: 'Synchronizovat z e-mailu' }).click();
  await expect(page.getByText('E-mailů ke zpracování: 3')).toBeVisible({ timeout: 30_000 });
  const brokenMail = page.getByRole('region', { name: 'Výpis rozbitý' });
  await expect(brokenMail.getByRole('alert')).toContainText('Řádek 2: neznámý kód účtování „3“');
  const csvMail = page.getByRole('region', { name: 'Výpis CSV' });
  const zipMail = page.getByRole('region', { name: 'Výpis ZIP' });
  await expect(csvMail.getByText('Nové: 2')).toBeVisible();
  await expect(zipMail.getByText('z archivu vypis.zip', { exact: false })).toBeVisible();
  await expect(zipMail.getByText('Nové: 1')).toBeVisible();
  await expect(zipMail.getByLabel('Cílový účet ve Firefly III').locator('option:checked')).toHaveText(/^Běžný účet/);

  await page.getByRole('button', { name: 'Importovat vybrané (3)' }).click();
  const confirm = page.getByRole('dialog', { name: 'Importovat transakce?' });
  await expect(confirm).toContainText('Běžný účet');
  await confirm.getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(page.getByText('Importováno: 3.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Ve schránce označeno jako zpracované: 2.', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Ke zpracování zůstává e-mailů: 1', { exact: false })).toBeVisible();
  await expect(csvMail.getByText('Označeno jako zpracované')).toBeVisible();

  // On the mail server: the keyword on the imported e-mails only.
  const flags = await flagsByMessageId(access(user));
  expect(flags.get('e2e-csv@test')).toContain(KEYWORD);
  expect(flags.get('e2e-zip@test')).toContain(KEYWORD);
  expect(flags.get('e2e-broken@test')).not.toContain(KEYWORD);
  expect(flags.get('e2e-other@test')).toEqual([]);

  // The next sync brings only the broken one back; skipping it marks it too, and then nothing is left.
  await page.getByRole('button', { name: 'Synchronizovat znovu' }).click();
  await expect(page.getByText('E-mailů ke zpracování: 1')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('region', { name: 'Výpis rozbitý' }).getByRole('button', { name: 'Přeskočit e-mail' }).click();
  await page.getByRole('dialog', { name: 'Přeskočit tento e-mail?' }).getByRole('button', { name: 'Přeskočit e-mail' }).click();
  await expect(page.getByRole('region', { name: 'Výpis rozbitý' }).getByText('Označeno jako zpracované')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Synchronizovat znovu' }).click();
  await expect(page.getByText('V e-mailu nejsou žádné nové výpisy.')).toBeVisible({ timeout: 30_000 });
  expect((await flagsByMessageId(access(user))).get('e2e-broken@test')).toContain(KEYWORD);

  // The imported rows are transactions of the demo.
  await go(page, '/transactions');
  await expect(txRow(page, CAFE)).toBeVisible();
  await expect(txRow(page, DEPOSIT)).toBeVisible();
});

test('card payments from the text of ČSOB e-mails: all of them, and the statement wins over a repeated one', async ({ page }, testInfo) => {
  const user = await newMailbox(`cards-${testInfo.project.name}`);
  const at = day.split('-').reverse().join('.');
  const html = cardMailHtml([
    { at: `${at} 17:02:05`, amount: '294,00 CZK', place: 'E2E-KARTA Bistro' },
    { at: `${at} 17:07:27`, amount: '67,15 CZK', place: 'E2E-KARTA Zmrzlina' },
    { at: `${at} 18:30:00`, amount: '1 234,50 CZK', place: 'E2E-KARTA Hračky' },
  ]);
  const csv = csobCsv({ account: '2801234567/2010', rows: [{ date: day, amount: '-67.15', id: 'E2E-KARTA-1', operation: 'Platba kartou', place: 'E2E-KARTA Zmrzlina' }] });
  await appendMails(access(user), [
    buildMail({ from: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Platba kartou', messageId: 'card@test', html }),
    buildMail({ from: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Výpis z účtu', messageId: 'statement@test', attachments: [{ name: 'vypis.csv', content: encodeCp1250(csv), type: 'text/csv' }] }),
  ]);
  await withToken(page);
  await presetMailbox(page, user, [
    { id: 'v', from: '*@csob.cz', subject: 'Výpis z účtu', folder: 'INBOX', extensions: ['csv'], hasZipPassword: false },
    { id: 'k', from: '*@csob.cz', subject: 'Platba kartou', folder: 'INBOX', extensions: [], cardPayments: 'csob', hasZipPassword: false },
  ]);
  await presetAi(page);
  const sent = await fakeCategories(page, 'Restaurace a kavárny');
  await openDemoAt(page, '/import');
  await page.getByRole('button', { name: 'Synchronizovat z e-mailu' }).click();
  const mail = page.getByRole('region', { name: 'Moje info - Platba kartou' });
  await expect(mail.getByText('E2E-KARTA Hračky')).toBeVisible({ timeout: 30_000 });
  await expect(mail.getByText('Nové: 2')).toBeVisible();
  await expect(mail.getByText('Už v jiném výpisu této synchronizace')).toBeVisible();
  // The AI fills in the rows without a category or budget, after its own consent, for all e-mails at once.
  await page.getByRole('button', { name: 'Doplnit přes AI' }).click();
  expect(sent).toHaveLength(0);
  await page.getByRole('dialog', { name: 'Odesílat transakce do Googlu?' }).getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(page.getByText('AI doplnila kategorie:', { exact: false })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('E2E-KARTA Hračky');
  expect(sent[0]).not.toContain('2801234567');
  await expect(mail.getByText('navrhla AI')).toHaveCount(2);
  await page.screenshot({ path: `test-results/cards-${testInfo.project.name}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Importovat vybrané (3)' }).click();
  await page.getByRole('dialog', { name: 'Importovat transakce?' }).getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(page.getByText('Importováno: 3.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Ve schránce označeno jako zpracované: 2.', { exact: false })).toBeVisible({ timeout: 30_000 });
  expect((await flagsByMessageId(access(user))).get('card@test')).toContain(KEYWORD);
});

test('one e-mail is imported alone: the card payments without the statement, even a payment that is in both', async ({ page }, testInfo) => {
  const user = await newMailbox(`alone-${testInfo.project.name}`);
  const at = day.split('-').reverse().join('.');
  const html = cardMailHtml([
    { at: `${at} 09:02:05`, amount: '318,00 CZK', place: 'E2E-SAM Oběd' },
    { at: `${at} 09:07:27`, amount: '58,20 CZK', place: 'E2E-SAM Káva' },
  ]);
  const csv = csobCsv({
    account: '2801234567/2010',
    rows: [
      { date: day, amount: '-58.20', id: 'E2E-SAM-1', operation: 'Platba kartou', place: 'E2E-SAM Káva' },
      { date: day, amount: '-777.10', id: 'E2E-SAM-2', operation: 'Platba kartou', place: 'E2E-SAM Nábytek' },
    ],
  });
  await appendMails(access(user), [
    buildMail({ from: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Platba kartou', messageId: 'alone-card@test', html }),
    buildMail({ from: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Výpis z účtu', messageId: 'alone-statement@test', attachments: [{ name: 'vypis.csv', content: encodeCp1250(csv), type: 'text/csv' }] }),
  ]);
  await withToken(page);
  await presetAi(page);
  const sent = await fakeCategories(page, 'Restaurace a kavárny');
  await presetMailbox(page, user, [{ id: 'k', from: '*@csob.cz', subject: '', folder: 'INBOX', extensions: ['csv'], cardPayments: 'csob', hasZipPassword: false }]);
  await openDemoAt(page, '/import');
  await page.getByRole('button', { name: 'Synchronizovat z e-mailu' }).click();
  const cards = page.getByRole('region', { name: 'Moje info - Platba kartou' });
  const statement = page.getByRole('region', { name: 'Moje info - Výpis z účtu' });
  await expect(cards.getByRole('button', { name: 'Importovat jen tyto (1)' })).toBeVisible({ timeout: 30_000 });
  await expect(statement.getByRole('button', { name: 'Importovat jen tyto (2)' })).toBeVisible();

  // Taking the payment over frees it here and blocks it in the statement; taking it back restores both.
  const coffee = cards.getByRole('checkbox', { name: /E2E-SAM Káva/ });
  await coffee.click();
  await expect(cards.getByRole('button', { name: 'Importovat jen tyto (2)' })).toBeVisible();
  await expect(statement.getByRole('button', { name: 'Importovat jen tyto (1)' })).toBeVisible();
  await coffee.click();
  await expect(statement.getByRole('button', { name: 'Importovat jen tyto (2)' })).toBeVisible();
  // Clearing the whole table gives the payment back to the statement too.
  await coffee.click();
  if (testInfo.project.name === 'desktop') {
    // The phone layout has no table header and so no "select all".
    const all = cards.getByRole('checkbox', { name: 'Vybrat všechny nové' });
    await all.click();
    await expect(statement.getByRole('button', { name: 'Importovat jen tyto (2)' })).toBeVisible();
    await all.click();
    await coffee.click();
  }

  // Only ticked rows go to the AI.
  await statement.getByRole('checkbox', { name: /E2E-SAM Nábytek/ }).click();
  await page.getByRole('button', { name: 'Doplnit přes AI' }).click();
  await page.getByRole('dialog', { name: 'Odesílat transakce do Googlu?' }).getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(page.getByText('AI doplnila kategorie:', { exact: false })).toBeVisible();
  expect(sent[0]).toContain('E2E-SAM Oběd');
  expect(sent[0]).not.toContain('E2E-SAM Nábytek');
  await statement.getByRole('checkbox', { name: /E2E-SAM Nábytek/ }).click();
  await page.screenshot({ path: `test-results/alone-${testInfo.project.name}.png`, fullPage: true });

  await cards.getByRole('button', { name: 'Importovat jen tyto (2)' }).click();
  const confirm = page.getByRole('dialog', { name: 'Importovat transakce?' });
  await expect(confirm).toContainText('Zapíše se 2 transakcí');
  await confirm.getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(cards.getByText('Importováno: 2.')).toBeVisible({ timeout: 30_000 });
  await expect(cards.getByText('Označeno jako zpracované', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(statement.getByText('Už v jiném výpisu této synchronizace')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Importovat vybrané (1)' })).toBeEnabled();
  const flags = await flagsByMessageId(access(user));
  expect(flags.get('alone-card@test')).toContain(KEYWORD);
  expect(flags.get('alone-statement@test')).not.toContain(KEYWORD);

  // The next sync knows the coffee from Firefly III and offers only the rest of the statement.
  await page.getByRole('button', { name: 'Synchronizovat znovu' }).click();
  await expect(page.getByText('E-mailů ke zpracování: 1')).toBeVisible({ timeout: 30_000 });
  await expect(statement.getByText('Nové: 1')).toBeVisible();
  await go(page, '/transactions');
  await expect(txRow(page, 'E2E-SAM Káva')).toHaveCount(1);
  await expect(txRow(page, 'E2E-SAM Nábytek')).toHaveCount(0);
});

test('the rule offers ČSOB and the AI for other banks, the AI only with its own consent', async ({ page }, testInfo) => {
  await presetMailbox(page, 'nobody@example.test');
  await openDemoAt(page, '/settings');
  await page.getByRole('button', { name: /^Pravidla pro banky/ }).click();
  const rules = page.getByRole('dialog', { name: 'Pravidla pro banky' });
  const select = rules.getByLabel('Platby kartou z textu e-mailu');
  await expect(select).toHaveValue('off');
  await select.selectOption({ label: 'ČSOB (bez AI)' });
  await expect(rules.getByText('E-maily „Moje info - Platba kartou“', { exact: false })).toBeVisible();
  await select.selectOption({ label: 'Jiná banka (přes AI)' });
  await expect(rules.getByText('Platby z e-mailů jiných bank čte AI', { exact: false })).toBeVisible();
  await page.screenshot({ path: `test-results/rules-${testInfo.project.name}.png` });
  await rules.getByRole('button', { name: 'Uložit' }).click();
  const consent = page.getByRole('dialog', { name: 'Odesílat platební e-maily do Googlu?' });
  await consent.getByRole('button', { name: 'Zrušit' }).click();
  await expect(rules).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('lampyris.imap'))).not.toContain('"ai"');
  await rules.getByRole('button', { name: 'Uložit' }).click();
  await consent.getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(rules).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('lampyris.imap'))).toContain('"cardPayments":"ai"');
});

test('plain http on a LAN address offers no e-mail sync', async ({ page }) => {
  const lan = lanAddress();
  test.skip(!lan, 'no non-loopback address in this environment');
  await openDemoAt(page, `http://${lan}:8097/settings`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await expect(page.getByRole('heading', { name: 'E-mailové výpisy', level: 2 })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Jen přes HTTPS');
  await expect(page.getByRole('button', { name: /^Nastavit e-mailovou schránku/ })).toHaveCount(0);
  await go(page, '/import');
  await expect(page.getByText('Synchronizace z e-mailu je dostupná jen přes HTTPS.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Synchronizovat z e-mailu' })).toHaveCount(0);
});

test('the endpoints refuse plain http from another address and requests without a Firefly III token', async ({ request }) => {
  const account = { host: 'imap.example.com', port: 993, security: 'tls', user: 'x@example.test', password: 'x' };
  const headers = { 'Content-Type': 'application/json', Authorization: TOKEN };
  const lan = lanAddress();
  if (lan) {
    const plain = await request.post(`http://${lan}:8097/imap/test`, { headers, data: { account } });
    expect(plain.status()).toBe(403);
    expect((await plain.json()).error).toBe('https-required');
    // Behind a TLS reverse proxy: the HTTPS check passes, the next rule (allowed hosts) answers.
    const proxied = await request.post(`http://${lan}:8097/imap/test`, { headers: { ...headers, 'X-Forwarded-Proto': 'https' }, data: { account } });
    expect((await proxied.json()).error).toBe('host-not-allowed');
  }
  const noToken = await request.post(`${BASE}/imap/test`, { headers: { 'Content-Type': 'application/json' }, data: { account } });
  expect(noToken.status()).toBe(401);
  expect((await noToken.json()).error).toBe('firefly-auth');
});

test('the default server (IMAP_ENABLED unset) shows nothing of the e-mail sync', async ({ page }) => {
  await openDemoAt(page, 'http://localhost:8095/import');
  await expect(page.getByLabel('Soubor výpisu')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Synchronizovat z e-mailu' })).toHaveCount(0);
  await go(page, '/settings');
  await expect(page.getByRole('heading', { name: 'E-mailové výpisy' })).toHaveCount(0);
});
