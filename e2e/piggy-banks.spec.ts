/* Piggy banks: the overview, adding and withdrawing money, and the editor. */
import { test, expect, openDemo, title, snackbar, czkIn } from './demo';

const card = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('main').locator('div').filter({ has: page.getByRole('button', { name: `Upravit pokladničku ${name}`, exact: true }) }).filter({ has: page.getByRole('button', { name: `Přidat do pokladničky ${name}`, exact: true }) }).last();

test('the overview shows totals and every piggy bank', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  await expect(title(page, 'Pokladničky')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Naspořeno celkem');
  await expect(main.getByRole('progressbar', { name: /^Naspořeno \d+ % z cílových částek$/ })).toBeVisible();
  for (const group of ['Spoření', 'Domácnost']) await expect(main.getByRole('heading', { name: group })).toBeVisible();
  for (const name of ['Dovolená u moře', 'Rezerva', 'Nový notebook']) await expect(card(page, name)).toBeVisible();
});

test('money is added to and withdrawn from a piggy bank', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  const before = await czkIn(card(page, 'Rezerva').getByText(/Kč/).first());

  await page.getByRole('button', { name: 'Přidat do pokladničky Rezerva', exact: true }).click();
  let sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Přidat do pokladničky' })).toBeVisible();
  await sheet.getByLabel('Částka', { exact: true }).fill('1000');
  await sheet.getByRole('button', { name: 'Přidat', exact: true }).click();
  await expect(snackbar(page)).toContainText('Do pokladničky „Rezerva“ přibylo 1 000,00 Kč');
  await expect(sheet).toBeHidden();
  await expect.poll(() => czkIn(card(page, 'Rezerva').getByText(/Kč/).first())).toBe(before + 1000);

  await page.getByRole('button', { name: 'Vybrat z pokladničky Rezerva', exact: true }).click();
  sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Vybrat z pokladničky' })).toBeVisible();
  await sheet.getByLabel('Částka', { exact: true }).fill('300+200');
  await sheet.getByRole('button', { name: 'Vybrat', exact: true }).click();
  await expect(snackbar(page)).toContainText('Z pokladničky „Rezerva“ jste vybrali 500,00 Kč');
  await expect.poll(() => czkIn(card(page, 'Rezerva').getByText(/Kč/).first())).toBe(before + 500);
});

test('a piggy bank is created, edited and deleted', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  await page.getByRole('link', { name: 'Nová pokladnička' }).click();
  await expect(title(page, 'Nová pokladnička')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název', { exact: true }).fill('E2E kolo');
  await page.getByRole('button', { name: 'Spořicí účet · CZK' }).click();
  await expect(page.getByRole('button', { name: 'Spořicí účet · CZK' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Cílová částka', { exact: true }).and(page.getByRole('textbox')).fill('20000');
  await save.click();
  await expect(title(page, 'Pokladničky')).toBeVisible();
  await expect(card(page, 'E2E kolo')).toContainText('z 20 000,00 Kč');

  await page.getByRole('button', { name: 'Upravit pokladničku E2E kolo', exact: true }).click();
  await expect(title(page, 'Upravit pokladničku')).toBeVisible();
  await page.getByLabel('Název', { exact: true }).fill('E2E kolo 2');
  await save.click();
  await expect(card(page, 'E2E kolo 2')).toBeVisible();

  await page.getByRole('button', { name: 'Upravit pokladničku E2E kolo 2', exact: true }).click();
  await page.getByRole('button', { name: 'Smazat pokladničku' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat pokladničku?' });
  await expect(dialog).toContainText('E2E kolo 2');
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Pokladničky')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upravit pokladničku E2E kolo 2', exact: true })).toHaveCount(0);
});
