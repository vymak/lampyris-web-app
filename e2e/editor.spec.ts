/* Transaction editor: every type, the calculator, splits, edit, duplicate, validation and the unsaved-changes dialog. */
import { test, expect, openDemo, go, title, txRow, snackbar, accountBalance, pickAccount, fillCombo, createWithdrawal, topBar } from './demo';

const save = (page: import('@playwright/test').Page) => page.getByRole('banner').getByRole('button', { name: 'Uložit' });

test('a withdrawal with a calculation is saved and changes the balance', async ({ page }) => {
  await openDemo(page);
  const before = await accountBalance(page, 'Běžný účet');

  await go(page, '/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Výdaj', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const amount = page.getByLabel('Částka', { exact: true });
  await amount.fill('120+85,50');
  await expect(page.getByText('= 205,50 Kč')).toBeVisible();
  await page.getByRole('button', { name: 'Spočítat' }).click();
  await expect(amount).toHaveValue('205,50');
  await fillCombo(page, 'Popis', 'E2E nákup s výpočtem');
  await pickAccount(page, 'Z účtu', 'Běžný účet');
  await expect(page.getByRole('button', { name: 'Z účtu, Běžný účet' })).toBeVisible();
  await fillCombo(page, 'Komu', 'Supermarket Lípa');
  await fillCombo(page, 'Kategorie', 'Potraviny');
  await page.getByRole('combobox', { name: 'Rozpočet' }).selectOption({ label: 'Jídlo' });
  await page.getByLabel('Poznámky').fill('Vytvořeno testem');
  await save(page).click();

  await expect(snackbar(page)).toContainText('Uloženo');
  await expect(page.getByRole('heading', { name: 'E2E nákup s výpočtem', level: 2 })).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('-205,50 Kč');
  await expect(main.getByRole('button', { name: 'Z účtu Běžný účet' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Komu Supermarket Lípa' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Kategorie Potraviny' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Rozpočet Jídlo' })).toBeVisible();
  await expect(main).toContainText('Vytvořeno testem');

  await go(page, '/transactions');
  await expect(txRow(page, 'E2E nákup s výpočtem')).toBeVisible();
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before - 205.5, 2);
});

test('a deposit is saved to the chosen account', async ({ page }) => {
  await openDemo(page);
  const before = await accountBalance(page, 'Hotovost');
  await go(page, '/transactions/new?type=DEPOSIT');
  await expect(title(page, 'Nový příjem')).toBeVisible();
  await page.getByLabel('Částka', { exact: true }).fill('1000');
  await fillCombo(page, 'Popis', 'E2E dárek');
  await fillCombo(page, 'Od koho', 'Babička');
  await pickAccount(page, 'Na účet', 'Hotovost');
  await save(page).click();
  await expect(page.getByRole('heading', { name: 'E2E dárek', level: 2 })).toBeVisible();
  await expect(page.getByRole('main').getByRole('img', { name: 'Příjem' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('+1 000,00 Kč');
  expect(await accountBalance(page, 'Hotovost')).toBeCloseTo(before + 1000, 2);
});

test('a transfer moves money between own accounts', async ({ page }) => {
  await openDemo(page);
  const checking = await accountBalance(page, 'Běžný účet');
  const savings = await accountBalance(page, 'Spořicí účet');
  await go(page, '/transactions/new');
  await page.getByRole('button', { name: 'Převod', exact: true }).click();
  await expect(title(page, 'Nový převod')).toBeVisible();
  await page.getByLabel('Částka', { exact: true }).fill('2500');
  await fillCombo(page, 'Popis', 'E2E spoření');
  await pickAccount(page, 'Z účtu', 'Spořicí účet');
  await pickAccount(page, 'Na účet', 'Běžný účet');
  // Swap the direction.
  await page.getByRole('button', { name: 'Prohodit účty' }).click();
  await expect(page.getByRole('button', { name: 'Z účtu, Běžný účet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Na účet, Spořicí účet' })).toBeVisible();
  await save(page).click();
  await expect(page.getByRole('heading', { name: 'E2E spoření', level: 2 })).toBeVisible();
  await expect(page.getByRole('main').getByRole('img', { name: 'Převod' })).toBeVisible();
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(checking - 2500, 2);
  expect(await accountBalance(page, 'Spořicí účet')).toBeCloseTo(savings + 2500, 2);
});

test('a split transaction is saved with its parts', async ({ page }) => {
  await openDemo(page);
  const before = await accountBalance(page, 'Běžný účet');
  await go(page, '/transactions/new');
  await page.getByLabel('Částka', { exact: true }).fill('100');
  await fillCombo(page, 'Popis', 'E2E jídlo');
  await page.getByRole('button', { name: 'Rozdělit transakci' }).click();
  await expect(page.getByRole('heading', { name: 'Položka 1' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Položka 2' })).toBeVisible();
  await page.getByLabel('Název skupiny').fill('E2E rozdělený nákup');
  await pickAccount(page, 'Z účtu', 'Běžný účet');

  const amounts = page.getByLabel('Částka', { exact: true });
  const descriptions = page.getByRole('combobox', { name: 'Popis', exact: true });
  const counterparties = page.getByRole('combobox', { name: 'Komu', exact: true });
  await expect(amounts).toHaveCount(2);
  await expect(amounts.first()).toHaveValue('100');
  await expect(descriptions.first()).toHaveValue('E2E jídlo');
  await counterparties.first().fill('Supermarket Lípa');
  await counterparties.first().press('Tab');
  await amounts.nth(1).fill('50');
  await descriptions.nth(1).fill('E2E drogerie');
  await descriptions.nth(1).press('Tab');
  await counterparties.nth(1).fill('Supermarket Lípa');
  await counterparties.nth(1).press('Tab');
  // A third part can be added and removed again.
  await page.getByRole('button', { name: 'Přidat položku' }).click();
  await expect(page.getByRole('heading', { name: 'Položka 3' })).toBeVisible();
  await page.getByRole('button', { name: 'Odebrat položku 3' }).click();
  await expect(page.getByRole('heading', { name: 'Položka 3' })).toHaveCount(0);
  await save(page).click();

  await expect(page.getByRole('heading', { name: 'E2E rozdělený nákup', level: 2 })).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Rozdělená transakce · 2 části');
  await expect(main).toContainText('E2E jídlo');
  await expect(main).toContainText('E2E drogerie');
  await expect(main).toContainText('-150,00 Kč');
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before - 150, 2);
});

test('editing a transaction changes it in place', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '300', description: 'E2E k úpravě' });
  await page.getByRole('button', { name: 'Upravit' }).click();
  await expect(title(page, 'Upravit transakci')).toBeVisible();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('300');
  await page.getByLabel('Částka', { exact: true }).fill('321');
  await fillCombo(page, 'Popis', 'E2E upraveno');
  await save(page).click();
  await expect(page.getByRole('heading', { name: 'E2E upraveno', level: 2 })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('-321,00 Kč');
  await go(page, '/transactions');
  await expect(txRow(page, 'E2E upraveno')).toBeVisible();
  await expect(txRow(page, 'E2E k úpravě')).toHaveCount(0);
});

test('duplicating a transaction creates a copy', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '42', description: 'E2E kopírovat' });
  await topBar(page).getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Duplikovat' }).click();
  await expect(title(page, 'Kopie transakce')).toBeVisible();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('42');
  await expect(page.getByRole('combobox', { name: 'Popis', exact: true })).toHaveValue('E2E kopírovat');
  await save(page).click();
  await expect(page.getByRole('heading', { name: 'E2E kopírovat', level: 2 })).toBeVisible();
  await go(page, '/transactions');
  await expect(txRow(page, 'E2E kopírovat')).toHaveCount(2);
});

test('invalid input shows errors and keeps Save disabled', async ({ page }) => {
  await openDemo(page, '/transactions/new');
  const amount = page.getByLabel('Částka', { exact: true });
  // Letters cannot be typed at all; a malformed number is reported right away.
  await amount.pressSequentially('abc');
  await expect(amount).toHaveValue('');
  await amount.fill('1,2,3');
  await expect(page.getByRole('alert').filter({ hasText: 'Neplatná částka' })).toBeVisible();
  await amount.fill('0');
  await amount.press('Tab');
  await expect(page.getByRole('alert').filter({ hasText: 'Částka musí být větší než nula' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Popis', exact: true }).focus();
  await page.getByRole('combobox', { name: 'Popis', exact: true }).press('Tab');
  await expect(page.getByRole('alert').filter({ hasText: 'Zadejte popis' })).toBeVisible();
  await expect(save(page)).toBeDisabled();

  await amount.fill('10');
  await fillCombo(page, 'Popis', 'E2E chyby');
  await expect(page.getByRole('alert').filter({ hasText: 'Zadejte popis' })).toHaveCount(0);

  // A transfer needs both accounts, and the source is not offered as the destination.
  await page.getByRole('button', { name: 'Převod', exact: true }).click();
  await pickAccount(page, 'Z účtu', 'Běžný účet');
  await expect(save(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Na účet', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Na účet' });
  await expect(picker.getByRole('option', { name: /^Spořicí účet / })).toBeVisible();
  await expect(picker.getByRole('option', { name: /^Běžný účet / })).toHaveCount(0);
  await picker.getByRole('option', { name: /^Spořicí účet / }).click();
  await expect(save(page)).toBeEnabled();
});

test('closing with unsaved changes asks first', async ({ page }) => {
  await openDemo(page, '/transactions');
  await page.getByRole('link', { name: /Přidat|Nová transakce/ }).click();
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  // Nothing typed: closes right away.
  await page.getByRole('button', { name: 'Zavřít' }).click();
  await expect(title(page, 'Transakce')).toBeVisible();

  await page.getByRole('link', { name: /Přidat|Nová transakce/ }).click();
  await page.getByLabel('Částka', { exact: true }).fill('55');
  await page.getByRole('button', { name: 'Zavřít' }).click();
  const dialog = page.getByRole('dialog', { name: 'Zahodit změny?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Pokračovat v úpravách' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('55');

  await page.getByRole('button', { name: 'Zavřít' }).click();
  await dialog.getByRole('button', { name: 'Zahodit' }).click();
  await expect(title(page, 'Transakce')).toBeVisible();
});
