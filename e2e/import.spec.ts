/*
 * Statement import in Demo mode: a generated ČSOB CSV (Windows-1250) of the demo checking account is uploaded, the
 * account is preselected by its number, a row is edited, the rows are imported after the confirmation, balances and
 * the transaction list change, and a second upload of the same file finds every row as already imported. A camt.053
 * XML statement is recognised by its IBAN.
 */
import { accountBalance, expect, go, openDemo, test, title, txRow } from './demo';
import { fakeCategories, presetAi } from './fakeGemini';
import { camt053Xml, csobCsv, encodeCp1250, encodeUtf8, gpcFile } from '../src/screens/import/testStatements';

/** A day two days back (never in the future in any time zone). */
const day = (() => {
  const d = new Date(Date.now() - 2 * 86_400_000);
  return d.toISOString().slice(0, 10);
})();

const CARD = 'E2E Papírnictví Duha';
const TRANSFER = 'E2E převod na spoření';
const DEPOSIT = 'E2E vrácení zálohy';

const csv = csobCsv({
  account: '2801234567/2010',
  rows: [
    { date: day, amount: '-127.30', id: 'E2E-1', operation: 'Platba kartou', place: CARD },
    { date: day, amount: '-2537.00', counterpartyAccount: '2801234575/2010', counterpartyName: TRANSFER, id: 'E2E-2', operation: 'Odchozí úhrada' },
    { date: day, amount: '1513.00', counterpartyAccount: '19-2000145399/0800', counterpartyName: DEPOSIT, id: 'E2E-3', operation: 'Příchozí úhrada', vs: '2026' },
  ],
});
const file = { name: 'vypis-csob.csv', mimeType: 'text/csv', buffer: Buffer.from(encodeCp1250(csv)) };

test('the AI fills in categories and budgets; income gets no budget, a declined consent sends nothing', async ({ page }) => {
  await presetAi(page);
  const sent = await fakeCategories(page, 'Restaurace a kavárny');
  await openDemo(page);
  await go(page, '/import');
  await page.getByLabel('Soubor výpisu').setInputFiles(file);
  const button = page.getByRole('button', { name: 'Doplnit přes AI' });
  await button.click();
  const consent = page.getByRole('dialog', { name: 'Odesílat transakce do Googlu?' });
  await consent.getByRole('button', { name: 'Zrušit' }).click();
  expect(sent).toHaveLength(0);
  await button.click();
  await consent.getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(page.getByText('AI doplnila kategorie: 2, rozpočty: 1.', { exact: false })).toBeVisible();
  expect(sent[0]).toContain(CARD);
  expect(sent[0]).not.toContain(TRANSFER);
  await expect(button).toHaveCount(0); // nothing is missing any more
  await expect(page.getByText('navrhla AI')).toHaveCount(2);
});

test('a row in another currency asks for the amount in the currency of the account', async ({ page }) => {
  await openDemo(page);
  const before = await accountBalance(page, 'Běžný účet');
  await go(page, '/import');
  const euro = csobCsv({ account: '2801234567/2010', rows: [{ date: day, amount: '-10.00', id: 'E2E-EUR', operation: 'Platba', message: 'E2E eurová platba' }] }).replace(';CZK;', ';EUR;');
  await page.getByLabel('Soubor výpisu').setInputFiles({ ...file, buffer: Buffer.from(encodeCp1250(euro)) });
  await expect(page.getByText('Výpis neuvádí částku v CZK.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Importovat vybrané (0)' })).toBeDisabled();
  await page.getByRole('button', { name: 'Upravit řádek: E2E eurová platba' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upravit transakci' });
  await dialog.getByLabel('Částka v CZK').fill('247,50');
  await page.screenshot({ path: `test-results/import-currency-${test.info().project.name}.png` });
  await dialog.getByRole('button', { name: 'Použít' }).click();
  await page.getByRole('button', { name: 'Importovat vybrané (1)' }).click();
  await page.getByRole('dialog', { name: 'Importovat transakce?' }).getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(page.getByText('Importováno: 1.')).toBeVisible({ timeout: 20_000 });
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before - 247.5, 2);
});

test('without the AI set up the import offers no AI button', async ({ page }) => {
  await openDemo(page);
  await go(page, '/import');
  await page.getByLabel('Soubor výpisu').setInputFiles(file);
  await expect(page.getByText('Nové: 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Doplnit přes AI' })).toHaveCount(0);
});

test('a ČSOB statement is imported into the demo and found again on a re-import', async ({ page }) => {
  await openDemo(page);
  const checkingBefore = await accountBalance(page, 'Běžný účet');
  const savingsBefore = await accountBalance(page, 'Spořicí účet');

  await go(page, '/import');
  await expect(title(page, 'Import výpisu')).toBeVisible();
  await expect(page.getByText('SEPA XML', { exact: false }).first()).toBeVisible();
  await page.getByLabel('Soubor výpisu').setInputFiles(file);

  await expect(page.getByText('ČSOB (CSV)', { exact: false })).toBeVisible();
  await expect(page.getByText('kódování Windows-1250', { exact: false })).toBeVisible();
  const target = page.getByLabel('Cílový účet ve Firefly III');
  await expect(target.locator('option:checked')).toHaveText(/^Běžný účet/);
  await expect(page.getByText('Účet je vybraný podle čísla účtu ve výpisu.')).toBeVisible();

  await expect(page.getByText('Nové: 3')).toBeVisible();
  await expect(page.getByText('Převody: 1')).toBeVisible();
  await expect(page.getByText('Převod na Spořicí účet')).toBeVisible();

  // Edit the card payment: a category of its own.
  await page.getByRole('button', { name: `Upravit řádek: ${CARD}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Upravit transakci' });
  await dialog.getByRole('combobox', { name: 'Kategorie' }).fill('E2E kancelář');
  await dialog.getByRole('combobox', { name: 'Kategorie' }).press('Tab');
  await dialog.getByRole('button', { name: 'Použít' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('main').getByText('E2E kancelář')).toBeVisible();

  await page.getByRole('button', { name: 'Importovat vybrané (3)' }).click();
  const confirm = page.getByRole('dialog', { name: 'Importovat transakce?' });
  await expect(confirm).toContainText('Běžný účet');
  await confirm.getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(page.getByText('Importováno: 3.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Importovat vybrané (0)' })).toBeDisabled();

  // Balances: -127.30 - 2537 + 1513 on the checking account, +2537 on savings.
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(checkingBefore - 1151.3, 2);
  expect(await accountBalance(page, 'Spořicí účet')).toBeCloseTo(savingsBefore + 2537, 2);

  await go(page, '/transactions');
  await expect(txRow(page, CARD)).toBeVisible();
  await expect(txRow(page, DEPOSIT)).toBeVisible();
  await txRow(page, CARD).click();
  await expect(page.getByText('E2E kancelář').first()).toBeVisible();

  // The same file again: everything is already there (by the bank's payment id).
  await go(page, '/import');
  await page.getByLabel('Soubor výpisu').setInputFiles(file);
  await expect(page.getByText('Už ve Firefly III: 3')).toBeVisible();
  await expect(page.getByText('Nové: 0')).toBeVisible();
  await expect(page.getByText('Už ve Firefly III (stejné ID platby)')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Importovat vybrané (0)' })).toBeDisabled();
});

test('a camt.053 statement preselects the account by its IBAN; an unknown file is refused', async ({ page }) => {
  await openDemo(page);
  await go(page, '/import');
  await page.getByLabel('Soubor výpisu').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello;world\n1;2\n') });
  await expect(page.getByRole('alert')).toContainText('Tento soubor neznám');

  const xml = camt053Xml({
    iban: 'CZ1120100000002801234567',
    from: day,
    to: day,
    closing: '1000.00',
    statements: [[{ date: day, amount: '-88.00', id: 'E2E-CAMT-1', counterpartyName: 'E2E Kavárna U Mostu', operation: 'Platba kartou' }]],
  });
  await page.getByLabel('Soubor výpisu').setInputFiles({ name: 'vypis.xml', mimeType: 'application/xml', buffer: Buffer.from(encodeUtf8(xml)) });
  await expect(page.getByText('camt.053 (XML)', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Cílový účet ve Firefly III').locator('option:checked')).toHaveText(/^Běžný účet/);
  await expect(page.getByText('Nové: 1')).toBeVisible();
  await expect(page.getByRole('main').getByText('E2E Kavárna U Mostu')).toBeVisible();
});

test('a GPC statement (Windows-1250) is imported and its closing balance compared', async ({ page }) => {
  await openDemo(page);
  const before = await accountBalance(page, 'Běžný účet');
  // GPC has no bank code: the demo account 2801234567/2010 is found by its number alone.
  const gpc = gpcFile({
    account: '2801234567',
    name: 'DEMO',
    statements: [{ number: 1, date: day, opening: '1000.00', items: [{ date: day, amount: '-64.50', document: '90001', name: 'E2E Trafika Na Rohu', texts: ['Platba kartou'] }] }],
  });
  await go(page, '/import');
  await page.getByLabel('Soubor výpisu').setInputFiles({ name: 'vypis.gpc', mimeType: 'application/octet-stream', buffer: Buffer.from(encodeCp1250(gpc)) });
  await expect(page.getByText('GPC (ABO)', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Cílový účet ve Firefly III').locator('option:checked')).toHaveText(/^Běžný účet/);
  await expect(page.getByText('Nové: 1')).toBeVisible();
  await page.getByRole('button', { name: 'Importovat vybrané (1)' }).click();
  await page.getByRole('dialog', { name: 'Importovat transakce?' }).getByRole('button', { name: 'Importovat', exact: true }).click();
  await expect(page.getByText('Importováno: 1.')).toBeVisible({ timeout: 20_000 });
  // The demo balance is not the statement's: the comparison says so.
  await expect(page.getByText('Konečný zůstatek podle výpisu: 935,50', { exact: false })).toBeVisible();
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before - 64.5, 2);
});

test('a damaged GPC line stops the import with the line and the reason', async ({ page }) => {
  await openDemo(page);
  await go(page, '/import');
  const gpc = gpcFile({ account: '2801234567', name: 'DEMO', statements: [{ number: 1, date: day, opening: '0', items: [{ date: day, amount: '-1.00', document: '1' }] }] });
  const broken = gpc.replace(/\r\n075(.{57})1/, (_m, middle: string) => `\r\n075${middle}3`);
  await page.getByLabel('Soubor výpisu').setInputFiles({ name: 'vypis.gpc', mimeType: 'application/octet-stream', buffer: Buffer.from(encodeCp1250(broken)) });
  await expect(page.getByRole('alert')).toContainText('Řádek 2: neznámý kód účtování „3“');
  await expect(page.getByText('Nové:')).toHaveCount(0);
});
