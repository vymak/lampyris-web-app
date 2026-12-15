/* Accounts: the tabs, search, the detail and the editor (create, edit, delete). */
import { test, expect, openDemo, go, title } from './demo';

test('the tabs list every account type', async ({ page }) => {
  await openDemo(page, '/accounts');
  await expect(title(page, 'Účty')).toBeVisible();
  const tabs = page.getByRole('tablist', { name: 'Účty' });
  await expect(tabs.getByRole('tab', { name: 'Majetek' })).toHaveAttribute('aria-selected', 'true');
  const main = page.getByRole('main');
  await expect(main).toContainText('Celkový zůstatek');
  for (const name of ['Běžný účet', 'Spořicí účet', 'Hotovost', 'Kreditní karta', 'Eurový účet']) {
    await expect(main.getByRole('button', { name: new RegExp(`^${name} `) })).toBeVisible();
  }
  await tabs.getByRole('tab', { name: 'Výdajové' }).click();
  await expect(main.getByRole('button', { name: /^Supermarket Lípa/ })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Příjmové' }).click();
  await expect(main.getByRole('button', { name: /^Zaměstnavatel s\.r\.o\./ })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Závazky' }).click();
  await expect(page).toHaveURL(/tab=liabilities/);
  await expect(main).toContainText('Závazky celkem');
  await expect(main.getByRole('button', { name: /^Hypotéka/ })).toBeVisible();
  await expect(main.getByRole('button', { name: /^Půjčka na auto/ })).toBeVisible();
});

test('search finds an account by name', async ({ page }) => {
  await openDemo(page, '/accounts');
  await page.getByRole('button', { name: 'Hledat účet' }).click();
  await page.getByRole('searchbox', { name: 'Název nebo číslo účtu' }).fill('Spoř');
  const main = page.getByRole('main');
  await expect(main.getByRole('button', { name: /^Spořicí účet/ })).toBeVisible();
  await expect(main.getByRole('button', { name: /^Běžný účet/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Zavřít hledání' }).click();
  await expect(main.getByRole('button', { name: /^Běžný účet/ })).toBeVisible();
});

test('the account detail shows balance, chart and transactions', async ({ page }) => {
  await openDemo(page, '/accounts');
  await page.getByRole('main').getByRole('button', { name: /^Běžný účet/ }).click();
  await expect(title(page, 'Běžný účet')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Zůstatek');
  await expect(main).toContainText('CZ11 2010 0000 0028 0123 4567');
  await expect(main.getByRole('button', { name: 'Kopírovat IBAN' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Vývoj zůstatku' })).toBeVisible();
  await main.getByRole('button', { name: 'Poslední rok' }).click();
  await expect(main.getByRole('button', { name: 'Poslední rok' })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('heading', { name: 'Podrobnosti' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Transakce' })).toBeVisible();
  await expect(main.getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();
});

test('an account is created, renamed and deleted', async ({ page }) => {
  await openDemo(page, '/accounts');
  await page.getByRole('link', { name: 'Nový účet' }).click();
  await expect(title(page, 'Nový účet aktiv')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název', { exact: true }).fill('E2E účet');
  await page.getByRole('combobox', { name: 'Druh účtu' }).selectOption({ label: 'Spořicí účet' });
  await page.getByLabel('Počáteční zůstatek').fill('1234,50');
  await save.click();

  await expect(title(page, 'E2E účet')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('1 234,50 Kč');
  await go(page, '/accounts');
  await expect(page.getByRole('main').getByRole('button', { name: /^E2E účet .*1 234,50 Kč/ })).toBeVisible();

  // Rename.
  await page.getByRole('main').getByRole('button', { name: /^E2E účet / }).click();
  await page.getByRole('button', { name: 'Upravit účet' }).click();
  await expect(title(page, 'Upravit účet')).toBeVisible();
  await expect(page.getByText('Typ účtu nelze po založení změnit.')).toBeVisible();
  await page.getByLabel('Název', { exact: true }).fill('E2E účet přejmenovaný');
  await save.click();
  await expect(title(page, 'E2E účet přejmenovaný')).toBeVisible();

  // Delete.
  await page.getByRole('button', { name: 'Upravit účet' }).click();
  await page.getByRole('button', { name: 'Smazat účet' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat účet „E2E účet přejmenovaný“?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Smazat účet' }).click();
  await expect(title(page, 'Účty')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: /^E2E účet/ })).toHaveCount(0);
});

test('an expense account can be created on its tab', async ({ page }) => {
  await openDemo(page, '/accounts?tab=expense');
  await page.getByRole('link', { name: 'Nový účet' }).click();
  await expect(page.getByRole('button', { name: 'Výdajový účet' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Název', { exact: true }).fill('E2E obchod');
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(title(page, 'E2E obchod')).toBeVisible();
});

test('leaving the account editor with changes asks first', async ({ page }) => {
  await openDemo(page, '/accounts');
  await page.getByRole('link', { name: 'Nový účet' }).click();
  await page.getByLabel('Název', { exact: true }).fill('Rozepsaný');
  await page.getByRole('button', { name: 'Zavřít' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button').last().click();
  await expect(title(page, 'Účty')).toBeVisible();
});
