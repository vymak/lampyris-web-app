/* Templates: saved from a transaction detail, used from the Templates screen and from the editor, renamed, deleted. */
import { test, expect, openDemo, go, title, snackbar, createWithdrawal, txRow, topBar } from './demo';

async function saveTemplate(page: import('@playwright/test').Page, name: string) {
  await topBar(page).getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Uložit jako šablonu' }).click();
  const dialog = page.getByRole('dialog', { name: 'Uložit jako šablonu' });
  await dialog.getByLabel('Název šablony').fill(name);
  await dialog.getByRole('button', { name: 'Uložit' }).click();
  await expect(snackbar(page)).toContainText(`Šablona „${name}“ uložena`);
}

test('a template saved from a detail fills a new transaction', async ({ page }) => {
  await openDemo(page, '/templates');
  await expect(page.getByRole('heading', { name: 'Zatím žádné šablony' })).toBeVisible();
  await createWithdrawal(page, { amount: '65', description: 'E2E ranní káva', counterparty: 'Kavárna Kotva' });
  await saveTemplate(page, 'Káva E2E');

  await go(page, '/templates');
  await expect(title(page, 'Šablony')).toBeVisible();
  const item = page.getByRole('main').getByRole('button', { name: /Káva E2E/ }).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(snackbar(page)).toContainText('Vyplněno ze šablony „Káva E2E“');
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('65');
  await expect(page.getByRole('combobox', { name: 'Popis', exact: true })).toHaveValue('E2E ranní káva');
  await expect(page.getByRole('button', { name: 'Z účtu, Běžný účet' })).toBeVisible();
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('heading', { name: 'E2E ranní káva', level: 2 })).toBeVisible();
  await go(page, '/transactions');
  await expect(txRow(page, 'E2E ranní káva')).toHaveCount(2);
});

test('the editor offers templates and can undo one', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '120', description: 'E2E oběd' });
  await saveTemplate(page, 'Oběd E2E');
  await go(page, '/transactions');
  await page.getByRole('link', { name: /Přidat/ }).click();
  await page.getByRole('button', { name: /^Šablony/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Vyplnit ze šablony' });
  await sheet.getByRole('button', { name: /Oběd E2E/ }).first().click();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('120');
  await snackbar(page).getByRole('button', { name: 'Zpět' }).click();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('');
});

test('a template is renamed and deleted', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '30', description: 'E2E jízdenka' });
  await saveTemplate(page, 'Jízdenka');
  await go(page, '/templates');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: /^Další možnosti|Možnosti/ }).first().click();
  await page.getByRole('menuitem', { name: 'Přejmenovat' }).click();
  const rename = page.getByRole('dialog', { name: 'Přejmenovat šablonu' });
  await rename.getByLabel('Název šablony').fill('Jízdenka MHD');
  await rename.getByRole('button', { name: 'Uložit' }).click();
  await expect(main.getByRole('button', { name: /Jízdenka MHD/ }).first()).toBeVisible();

  await main.getByRole('button', { name: /^Další možnosti|Možnosti/ }).first().click();
  await page.getByRole('menuitem', { name: 'Smazat' }).click();
  const confirm = page.getByRole('dialog', { name: 'Smazat šablonu?' });
  await expect(confirm).toContainText('Jízdenka MHD');
  await confirm.getByRole('button', { name: 'Smazat' }).click();
  await expect(page.getByRole('heading', { name: 'Zatím žádné šablony' })).toBeVisible();
});
