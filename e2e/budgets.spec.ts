/* Budgets: the overview, the detail, the quick limit dialog and the editor (create, edit, delete). */
import { test, expect, openDemo, go, title, czkIn } from './demo';

const budgetRow = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('main').getByRole('button', { name: new RegExp(`^${name} .*Upravit limit rozpočtu ${name}`) });

test('the overview shows the period, totals and every budget', async ({ page }) => {
  await openDemo(page, '/budgets');
  await expect(title(page, 'Rozpočty')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Rozpočtováno');
  await expect(main).toContainText('Utraceno');
  await expect(main.getByRole('heading', { name: 'S limitem' })).toBeVisible();
  for (const name of ['Jídlo', 'Doprava', 'Zábava', 'Domácnost']) await expect(budgetRow(page, name)).toBeVisible();
  await main.getByRole('button', { name: /^Výdaje podle rozpočtů/ }).click();
  await expect(main.getByRole('button', { name: /^Výdaje podle rozpočtů/ })).toHaveAttribute('aria-expanded', 'false');

  const selected = main.getByRole('button', { name: /^Vybrané období: / });
  const current = await selected.innerText();
  await main.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(selected).not.toHaveText(current);
  await main.getByRole('button', { name: 'Následující období' }).click();
  await expect(selected).toHaveText(current);
});

test('the quick limit dialog changes a limit on the overview', async ({ page }) => {
  await openDemo(page, '/budgets');
  await page.getByRole('button', { name: 'Upravit limit rozpočtu Jídlo', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Limit rozpočtu' })).toBeVisible();
  await expect(dialog).toContainText('Současný limit');
  await dialog.getByLabel('Částka limitu').fill('9500');
  await dialog.getByRole('button', { name: 'Uložit' }).click();
  await expect(dialog).toBeHidden();
  await expect(budgetRow(page, 'Jídlo')).toContainText('z 9 500,00 Kč');
  expect(await czkIn(budgetRow(page, 'Jídlo'))).toBe(9500);
  await expect(page.getByRole('main')).toContainText(/Rozpočtováno\s*19\s000,00\sKč/);
});

test('the budget detail shows spending and opens the limit dialog', async ({ page }) => {
  await openDemo(page, '/budgets');
  await budgetRow(page, 'Doprava').click();
  await expect(title(page, 'Doprava')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('progressbar', { name: /^Vyčerpáno \d+ %$/ })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Průběh čerpání' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Transakce' })).toBeVisible();
  await main.getByRole('button', { name: 'Změnit částku' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Částka limitu').fill('4000');
  await dialog.getByRole('button', { name: 'Uložit' }).click();
  await expect(dialog).toBeHidden();
  await expect(main).toContainText(/Limit\s*4\s000,00\sKč/);
});

test('a budget is created, renamed and deleted', async ({ page }) => {
  await openDemo(page, '/budgets');
  await page.getByRole('link', { name: 'Nový rozpočet' }).click();
  await expect(title(page, 'Nový rozpočet')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název', { exact: true }).fill('E2E rozpočet');
  await page.getByRole('radio', { name: /^Pevná částka/ }).check();
  await page.getByLabel('Částka za období').fill('3000');
  await save.click();
  await expect(title(page, 'E2E rozpočet')).toBeVisible();

  await go(page, '/budgets');
  await expect(budgetRow(page, 'E2E rozpočet')).toContainText('z 3 000,00 Kč');
  await budgetRow(page, 'E2E rozpočet').click();
  await page.getByRole('button', { name: 'Upravit rozpočet' }).click();
  await expect(title(page, 'Upravit rozpočet')).toBeVisible();
  await page.getByLabel('Název', { exact: true }).fill('E2E rozpočet 2');
  await save.click();
  await expect(title(page, 'E2E rozpočet 2')).toBeVisible();

  await page.getByRole('button', { name: 'Upravit rozpočet' }).click();
  await page.getByRole('button', { name: 'Smazat rozpočet' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat rozpočet?' });
  await expect(dialog).toContainText('E2E rozpočet 2');
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Rozpočty')).toBeVisible();
  await expect(budgetRow(page, 'E2E rozpočet 2')).toHaveCount(0);
});

test('the budget editor validates its name', async ({ page }) => {
  await openDemo(page, '/budgets/new');
  await page.getByLabel('Název', { exact: true }).fill('Jídlo');
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('main')).toContainText('Tento název už se používá.');
  await expect(title(page, 'Nový rozpočet')).toBeVisible();
});
