/*
 * Subscriptions: the overview, an expanded subscription and the editor (create, edit, delete). On desktop a row also
 * opens its editor beside the list (e2e/panes.spec.ts), so the list is found with listOf().
 */
import { test, expect, openDemo, title, listOf } from './demo';

const row = (page: import('@playwright/test').Page, name: string) => listOf(page, 'Pravidelné platby').getByRole('button', { name: new RegExp(`^${name}, (Rozbalit|Sbalit)$`) });

test('the overview shows the period, totals and active subscriptions', async ({ page }) => {
  await openDemo(page, '/subscriptions');
  await expect(title(page, 'Pravidelné platby')).toBeVisible();
  const main = listOf(page, 'Pravidelné platby');
  await expect(main).toContainText('Očekáváno v období');
  await expect(main).toContainText('Průměrně za měsíc');
  await expect(main.getByRole('heading', { name: 'Aktivní' })).toBeVisible();
  for (const name of ['Posilovna', 'Streamovací služba', 'Mobilní tarif', 'Pojištění auta']) await expect(row(page, name)).toBeVisible();

  await row(page, 'Posilovna').click();
  await expect(row(page, 'Posilovna')).toHaveAttribute('aria-expanded', 'true');
  await expect(main).toContainText('Další platba');
  await expect(main.getByRole('button', { name: 'Upravit pravidelnou platbu Posilovna' })).toBeVisible();
  await row(page, 'Posilovna').click();
  await expect(row(page, 'Posilovna')).toHaveAttribute('aria-expanded', 'false');

  const selected = main.getByRole('button', { name: /^Vybrané období: / });
  const current = await selected.innerText();
  await main.getByRole('button', { name: 'Následující období' }).click();
  await expect(selected).not.toHaveText(current);
});

test('a subscription is created, edited and deleted', async ({ page }) => {
  await openDemo(page, '/subscriptions');
  await page.getByRole('button', { name: 'Nová platba' }).click();
  await expect(title(page, 'Nová pravidelná platba')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název', { exact: true }).fill('E2E internet');
  await page.getByLabel('Částka', { exact: true }).fill('599');
  await page.getByRole('group', { name: 'Frekvence' }).getByRole('button', { name: 'Měsíčně' }).click();
  await page.getByLabel('Text v popisu transakce').fill('Internet E2E');
  await save.click();
  await expect(title(page, 'Pravidelné platby')).toBeVisible();
  await expect(row(page, 'E2E internet')).toContainText('599,00 Kč');

  await row(page, 'E2E internet').click();
  await page.getByRole('button', { name: 'Upravit pravidelnou platbu E2E internet' }).click();
  await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
  await page.getByLabel('Částka', { exact: true }).fill('649');
  await save.click();
  await expect(row(page, 'E2E internet')).toContainText('649,00 Kč');

  await row(page, 'E2E internet').click();
  await page.getByRole('button', { name: 'Upravit pravidelnou platbu E2E internet' }).click();
  await page.getByRole('button', { name: /^Smazat/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Pravidelné platby')).toBeVisible();
  await expect(row(page, 'E2E internet')).toHaveCount(0);
});

test('the subscription editor requires a name and an amount', async ({ page }) => {
  await openDemo(page, '/subscriptions/new');
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('main').getByText(/Zadejte|Vyplňte/).first()).toBeVisible();
  await expect(title(page, 'Nová pravidelná platba')).toBeVisible();
});
