/*
 * Reconciliation and the PDF overview in Demo mode: the difference follows the ticks, the app names the transaction
 * that explains it, saving marks the transactions and books a correction, and both PDFs are downloaded.
 */
import { readFileSync } from 'node:fs';
import { expect, go, openDemo, test, title } from './demo';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
/** The same day as the date field shows it in Czech ("18. 11. 2026"). */
const shown = (daysAgo: number) => {
  const [y, m, d] = iso(daysAgo).split('-').map(Number);
  return new RegExp(`^${d}\\.\\s${m}\\.\\s${y}$`);
};
const czk = (value: number) => value.toFixed(2).replace('.', ',');

test('an account is reconciled with a correction and its protocol is saved', async ({ page }, info) => {
  await openDemo(page);
  await go(page, '/accounts');
  await page.getByRole('link', { name: /^Běžný účet/ }).or(page.getByRole('button', { name: /^Běžný účet/ })).first().click();
  await page.getByRole('button', { name: 'Odsouhlasit s výpisem' }).click();
  await expect(title(page, 'Odsouhlasení účtu')).toBeVisible();
  await page.getByLabel('Začátek výpisu').fill(iso(30));
  await page.getByLabel('Konec výpisu').fill(iso(1));
  await expect(page.getByText('Zadejte konečný zůstatek z výpisu.')).toBeVisible();
  const stored = (await page.getByText(/^Ve Firefly III: /).last().innerText()).replace(/[^\d,-]/g, '').replace(',', '.');
  const balance = Number(stored);

  // The statement fits: nothing is left to explain.
  await page.getByLabel('Konečný zůstatek na výpisu').fill(czk(balance));
  await expect(page.getByText('Sedí přesně. Stačí potvrdit.')).toBeVisible();

  // One transaction is not on it: unticking it changes the difference and the app finds it.
  const boxes = page.getByRole('region', { name: 'V období výpisu' }).getByRole('checkbox');
  await boxes.first().uncheck();
  await expect(page.getByText(/Rozdíl vysvětluje nezaškrtnutá transakce/)).toBeVisible();
  await page.getByRole('button', { name: 'Zaškrtnout', exact: true }).click();
  await expect(boxes.first()).toBeChecked();

  await page.getByLabel('Konečný zůstatek na výpisu').fill(czk(balance + 12.34));
  // A look at a transaction does not throw the work away.
  await boxes.nth(1).uncheck();
  await page.getByRole('button', { name: /^Otevřít transakci: / }).first().click();
  await expect(title(page, 'Odsouhlasení účtu')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByLabel('Konečný zůstatek na výpisu')).toHaveValue(czk(balance + 12.34));
  await expect(page.getByLabel('Začátek výpisu')).toHaveValue(shown(30));
  await expect(boxes.nth(1)).not.toBeChecked();
  await boxes.nth(1).check();

  await page.screenshot({ path: info.outputPath('reconcile.png'), fullPage: true });
  await page.getByRole('button', { name: /^Odsouhlasit \(/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Odsouhlasit účet?' });
  // First without the correction: it can still be booked afterwards.
  await dialog.getByRole('button', { name: 'Odsouhlasit', exact: true }).click();
  await expect(page.getByText(/^Transakce jsou odsouhlasené, zbývá rozdíl/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Vyrovnat rozdíl' }).click();
  await expect(dialog.getByRole('radio', { name: /Vyrovnat rozdíl/ })).toBeChecked();
  await page.screenshot({ path: info.outputPath('reconcile-confirm.png') });
  await dialog.getByRole('button', { name: 'Odsouhlasit', exact: true }).click();
  await expect(page.getByText(/^Účet je odsouhlasený k /)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('reconcile-done.png') });

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Uložit protokol (PDF)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^lampyris-odsouhlaseni-.*\.pdf$/);
  expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe('%PDF-');

  // The editor of a reconciled transaction warns.
  // In the statement's period (today's transactions after it are listed above it, not reconciled).
  await page.getByRole('region', { name: 'V období výpisu' }).getByRole('button', { name: /^Otevřít transakci: / }).nth(1).click();
  await page.getByRole('button', { name: 'Upravit', exact: true }).first().click();
  await expect(page.getByText(/^Transakce je odsouhlasená s bankovním výpisem/)).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(title(page, 'Odsouhlasení účtu')).toBeVisible();

  // A mark can be taken off again.
  const marks = page.getByRole('button', { name: /^Zrušit odsouhlasení: / });
  await expect(marks.nth(1)).toBeVisible();
  const count = await marks.count();
  await marks.nth(1).click();
  await expect(marks).toHaveCount(count - 1);

  // Another statement starts with its own ticks.
  await page.getByRole('button', { name: 'Zrušit zaškrtnutí' }).click();
  await expect(boxes.first()).not.toBeChecked();
  await page.getByLabel('Začátek výpisu').fill(iso(29));
  await expect(boxes.first()).toBeChecked();
});

test('the overview of a period is saved as a PDF', async ({ page }) => {
  await openDemo(page, '/export?format=pdf');
  await page.getByRole('radio', { name: /Minulý měsíc/ }).check();
  await page.getByRole('switch', { name: /Připojit seznam transakcí/ }).click();
  await page.getByRole('button', { name: 'Vytvořit PDF' }).click();
  const link = page.getByRole('link', { name: 'Uložit do zařízení' });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^lampyris-prehled-.*\.pdf$/);
  expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe('%PDF-');
});
