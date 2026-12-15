/* Recurring transactions: the overview, the detail (create now, pause) and the editor. */
import { test, expect, openDemo, go, title, snackbar } from './demo';

const row = (page: import('@playwright/test').Page, name: string) => page.getByRole('main').getByRole('button', { name: `${name}, Otevřít detail`, exact: true });

test('the overview shows the monthly estimate and active recurrences', async ({ page }) => {
  await openDemo(page, '/recurrences');
  await expect(title(page, 'Opakované transakce')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Měsíční odhad');
  await expect(main.getByRole('heading', { name: 'Aktivní' })).toBeVisible();
  for (const name of ['Kapesné', 'Mobilní tarif', 'Splátka hypotéky', 'Pojištění auta']) await expect(row(page, name)).toBeVisible();
});

test('the detail creates a transaction now and pauses the recurrence', async ({ page }) => {
  await openDemo(page, '/recurrences');
  await row(page, 'Kapesné').click();
  await expect(title(page, 'Kapesné')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Plán' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Nejbližší termíny' })).toBeVisible();
  await expect(main).toContainText('Zatím nebyla vytvořena žádná transakce.');

  await main.getByRole('button', { name: 'Vytvořit teď' }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Vytvořit transakci teď');
  await dialog.getByRole('button', { name: 'Pokračovat' }).click();
  dialog = page.getByRole('dialog', { name: 'Vytvořit skutečnou transakci?' });
  await dialog.getByRole('button', { name: 'Vytvořit', exact: true }).click();
  await expect(snackbar(page)).toContainText('Transakce vytvořena');
  await expect(main.getByRole('heading', { name: 'Vytvořené transakce' })).toBeVisible();
  await expect(main.getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();
  await expect(main).not.toContainText('Zatím nebyla vytvořena žádná transakce.');

  // The created transaction is in the list.
  await go(page, '/transactions');
  await expect(page.getByRole('main').getByRole('button', { name: /^Kapesné, Otevřít detail$/ }).first()).toBeVisible();
  await page.goBack();

  const active = page.getByRole('switch', { name: 'Aktivní' });
  await expect(active).toBeChecked();
  await active.click();
  await expect(active).not.toBeChecked();
  await expect(main).toContainText('Pozastaveno, nové transakce se nevytvářejí.');
  await go(page, '/recurrences');
  await expect(page.getByRole('main').getByRole('heading', { name: /^Neaktivní \(1\)/ })).toBeVisible();
});

test('a recurrence is created, edited and deleted', async ({ page }) => {
  await openDemo(page, '/recurrences');
  await page.getByRole('button', { name: 'Nová opakovaná' }).click();
  await expect(title(page, 'Nová opakovaná transakce')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Částka', { exact: true }).fill('350');
  await page.getByLabel('Název', { exact: true }).fill('E2E předplatné');
  await page.getByLabel('Popis vytvářených transakcí').fill('E2E platba');
  await page.getByRole('textbox', { name: 'Z účtu' }).click();
  await page.getByRole('dialog').getByRole('option', { name: /^Běžný účet/ }).click();
  await page.getByRole('textbox', { name: 'Komu' }).click();
  await page.getByRole('dialog').getByRole('searchbox').fill('Kino Svět');
  await page.getByRole('dialog').getByRole('option', { name: /Kino Svět/ }).first().click();
  await page.getByRole('combobox', { name: 'Opakování' }).selectOption({ label: 'Týdně' });
  await page.getByRole('group', { name: 'Konec opakování' }).getByRole('button', { name: 'Počet' }).click();
  await page.getByLabel('Počet opakování').fill('10');
  await save.click();

  await expect(title(page, 'E2E předplatné')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('-350,00 Kč');
  await expect(main).toContainText('Každý týden');

  await page.getByRole('button', { name: 'Upravit' }).click();
  await page.getByLabel('Název', { exact: true }).fill('E2E předplatné 2');
  await save.click();
  await expect(title(page, 'E2E předplatné 2')).toBeVisible();

  await page.getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Smazat opakovanou transakci' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat opakovanou transakci?' });
  await expect(dialog).toContainText('E2E předplatné 2');
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Opakované transakce')).toBeVisible();
  await expect(row(page, 'E2E předplatné 2')).toHaveCount(0);
});
