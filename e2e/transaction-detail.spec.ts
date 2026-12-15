/* Transaction detail: attachments (upload, delete), links between transactions, delete. */
import { test, expect, openDemo, go, txRow, snackbar, createWithdrawal, tinyPng, accountBalance, topBar, isDesktop } from './demo';

test('the detail shows the transaction and its sections', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '77', description: 'E2E detail', counterparty: 'Pekárna U Mlýna' });
  const main = page.getByRole('main');
  await expect(main.getByRole('img', { name: 'Výdaj' })).toBeVisible();
  await expect(main).toContainText('-77,00 Kč');
  await expect(main.getByRole('button', { name: 'Z účtu Běžný účet' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Komu Pekárna U Mlýna' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Přidat přílohu' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Propojit s jinou transakcí' })).toBeVisible();
  await expect(main.getByText(/^ID transakce \d+$/)).toBeVisible();
  // The account opens its detail.
  await main.getByRole('button', { name: 'Z účtu Běžný účet' }).click();
  await expect(page.getByRole('heading', { name: 'Běžný účet', level: 1 })).toBeVisible();
});

test('an attachment can be uploaded and deleted', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '15', description: 'E2E s přílohou' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Přidat přílohu' }).click();
  await (await chooser).setFiles(tinyPng('uctenka-e2e.png'));
  await expect(snackbar(page)).toContainText('Příloha byla nahrána.');
  const item = page.getByRole('button', { name: 'uctenka-e2e.png, Otevřít přílohu' });
  await expect(item).toBeVisible();

  await page.getByRole('button', { name: 'Možnosti přílohy uctenka-e2e.png' }).click();
  await expect(page.getByRole('menuitem', { name: 'Stáhnout' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Smazat' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat přílohu?' });
  await expect(dialog).toContainText('uctenka-e2e.png');
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(snackbar(page)).toContainText('Příloha byla smazána.');
  await expect(item).toHaveCount(0);
});

test('two transactions can be linked and unlinked', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '500', description: 'E2E platba' });
  await page.getByRole('button', { name: 'Propojit s jinou transakcí' }).click();
  const dialog = page.getByRole('dialog', { name: 'Propojit transakci' });
  await expect(dialog.getByRole('heading', { name: 'Typ propojení' })).toBeVisible();
  const create = dialog.getByRole('button', { name: 'Propojit', exact: true });
  await expect(create).toBeDisabled();
  await dialog.getByRole('button', { name: 'Vrácení peněz' }).click();
  await dialog.getByRole('textbox', { name: 'Hledat transakci' }).fill('Splátka hypotéky');
  await dialog.getByRole('button', { name: 'Splátka hypotéky, Otevřít detail' }).first().click();
  await expect(create).toBeEnabled();
  await create.click();
  await expect(snackbar(page)).toContainText('Transakce byly propojeny.');
  await expect(dialog).toBeHidden();
  const main = page.getByRole('main');
  await expect(main).toContainText('Propojení');
  await expect(main).toContainText('Splátka hypotéky');

  await main.getByRole('button', { name: 'Možnosti propojení s transakcí Splátka hypotéky' }).click();
  await page.getByRole('menuitem', { name: 'Odebrat propojení' }).click();
  await page.getByRole('dialog', { name: 'Odebrat propojení?' }).getByRole('button', { name: 'Odebrat propojení' }).click();
  await expect(snackbar(page)).toContainText('Propojení bylo odebráno.');
  await expect(main.getByRole('button', { name: /^Možnosti propojení/ })).toHaveCount(0);
});

test('deleting a transaction removes it and restores the balance', async ({ page }, info) => {
  await openDemo(page, '/transactions');
  const before = await accountBalance(page, 'Běžný účet');
  await createWithdrawal(page, { amount: '999', description: 'E2E ke smazání' });
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before - 999, 2);
  await go(page, '/transactions');
  await txRow(page, 'E2E ke smazání').click();
  // Wait for the detail (on desktop it opens beside the list: two top bars), so the menu is the detail's.
  await expect(page).toHaveURL(/\/transactions\/\d+$/);
  await expect(page.getByRole('banner')).toHaveCount(isDesktop(info) ? 2 : 1);

  await topBar(page).getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Smazat' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat transakci?' });
  await expect(dialog).toContainText('Transakce „E2E ke smazání“ bude trvale smazána.');
  await dialog.getByRole('button', { name: 'Zrušit' }).click();
  await expect(dialog).toBeHidden();
  await topBar(page).getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Smazat' }).click();
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(snackbar(page)).toContainText('Transakce byla smazána.');
  await expect(page.getByRole('heading', { name: 'Transakce', level: 1 })).toBeVisible();
  await expect(txRow(page, 'E2E ke smazání')).toHaveCount(0);
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before, 2);
});
