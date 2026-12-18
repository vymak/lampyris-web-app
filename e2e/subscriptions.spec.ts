/*
 * Subscriptions: the overview, an expanded subscription, the editor (create, edit, delete) and the detail (web only).
 * On desktop a row also opens its detail beside the list and a save shows the saved subscription's detail there, so
 * the list is found with listOf() and its title by any heading level.
 */
import type { Page } from '@playwright/test';
import { test, expect, openDemo, go, title, topBar, listOf, isDesktop } from './demo';

const row = (page: Page, name: string) => listOf(page, 'Pravidelné platby').getByRole('button', { name: new RegExp(`^${name}, (Rozbalit|Sbalit)$`) });
const listTitle = (page: Page) => page.getByRole('heading', { name: 'Pravidelné platby', exact: true });

/** Expands the row of [name] (on desktop it may be expanded already: the list stays beside the pane). */
async function expand(page: Page, name: string): Promise<void> {
  const r = row(page, name);
  if ((await r.getAttribute('aria-expanded')) !== 'true') await r.click();
  await expect(r).toHaveAttribute('aria-expanded', 'true');
}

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
  // The editor has left (desktop: to the saved subscription's detail beside the list).
  await expect(page).toHaveURL(/\/subscriptions(\/\d+)?$/);
  await expect(listTitle(page)).toBeVisible();
  await expect(row(page, 'E2E internet')).toContainText('599,00 Kč');

  await expand(page, 'E2E internet');
  await page.getByRole('button', { name: 'Upravit pravidelnou platbu E2E internet' }).click();
  await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
  await page.getByLabel('Částka', { exact: true }).fill('649');
  await save.click();
  await expect(page).toHaveURL(/\/subscriptions(\/\d+)?$/);
  await expect(row(page, 'E2E internet')).toContainText('649,00 Kč');

  await expand(page, 'E2E internet');
  await page.getByRole('button', { name: 'Upravit pravidelnou platbu E2E internet' }).click();
  await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
  await page.getByRole('button', { name: /^Smazat/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Smazat' }).click();
  await expect(listTitle(page)).toBeVisible();
  await expect(row(page, 'E2E internet')).toHaveCount(0);
});

test('the subscription editor requires a name and an amount', async ({ page }) => {
  await openDemo(page, '/subscriptions/new');
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('main').getByText(/Zadejte|Vyplňte/).first()).toBeVisible();
  await expect(title(page, 'Nová pravidelná platba')).toBeVisible();
});

test('on desktop a row opens its detail beside the list', async ({ page }, info) => {
  test.skip(!isDesktop(info), 'desktop layout only');
  await openDemo(page, '/subscriptions');
  await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();

  await row(page, 'Posilovna').click();
  await expect(page).toHaveURL(/\/subscriptions\/[\w-]+$/);
  await expect(title(page, 'Posilovna')).toBeAttached();
  const detail = page.getByRole('main');
  for (const text of ['890,00 Kč', 'Měsíčně', 'První platba', 'Končí', 'Platby', 'Zaplaceno od', 'Očekáváno do']) await expect(detail).toContainText(text);
  // The demo pays the gym every month: its payments open their transactions.
  const payment = detail.getByRole('button', { name: /, Otevřít transakci$/ }).first();
  await expect(payment).toBeVisible();
  await expect(listOf(page, 'Pravidelné platby').locator('[aria-current="true"]')).toContainText('Posilovna');
  await page.screenshot({ path: info.outputPath('desktop-subscription-detail.png') });

  // The editor opened from the detail returns to it.
  const url = page.url();
  await topBar(page).getByRole('button', { name: 'Upravit', exact: true }).click();
  await expect(page).toHaveURL(/\/subscriptions\/[\w-]+\/edit$/);
  await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
  await topBar(page).getByRole('button', { name: 'Zavřít', exact: true }).click();
  await expect(page).toHaveURL(url);

  await payment.click();
  await expect(page).toHaveURL(/\/transactions\/[\w-]+$/);
  await go(page, new URL(url).pathname);

  // Deleting from the detail clears the pane.
  await topBar(page).getByRole('button', { name: 'Smazat pravidelnou platbu', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Smazat', exact: true }).click();
  await expect(page).toHaveURL(/\/subscriptions$/);
  await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();
  await expect(row(page, 'Posilovna')).toHaveCount(0);
});

test('an unknown subscription is not found', async ({ page }) => {
  await openDemo(page, '/subscriptions/999999');
  await expect(page.getByText('Nenalezeno')).toBeVisible();
});
