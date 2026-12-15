/*
 * The desktop layout (≥ 1100 px, web only): the labelled side menu, lists with their detail side by side
 * (transactions, accounts, budgets, rules) and the transaction editor in the list's pane or as a side sheet over
 * other screens. Phones and tablets keep the Android layout (shell.spec.ts and the feature specs cover them).
 */
import type { Page } from '@playwright/test';
import { test, expect, openDemo, go, title, anyTxRow, txRow, fillCombo, pickAccount, snackbar, topBar, isDesktop } from './demo';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Lampyris' }).filter({ visible: true });
const list = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const save = (page: Page) => page.getByRole('banner').getByRole('button', { name: 'Uložit' });

/** The name of a transaction row ("<title>, Otevřít detail" → "<title>"). */
async function rowName(row: import('@playwright/test').Locator): Promise<string> {
  return (await row.getAttribute('aria-label'))!.replace(/, Otevřít detail$/, '');
}

test.describe('desktop', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(!isDesktop(info), 'desktop layout only');
  });

  test('the side menu lists every section and highlights the current one', async ({ page }, info) => {
    await openDemo(page);
    await expect(nav(page).getByRole('img', { name: 'Lampyris' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Více' })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Přidat transakci' })).toBeVisible();
    for (const group of ['Analýza a třídění', 'Plánování', 'Aplikace']) await expect(nav(page).getByRole('group', { name: group })).toBeVisible();
    await expect(nav(page).getByRole('group', { name: 'Plánování' }).getByRole('link', { name: 'Pravidla' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('desktop-dashboard.png') });

    const items: [string, string][] = [
      ['Transakce', 'Transakce'],
      ['Účty', 'Účty'],
      ['Rozpočty', 'Rozpočty'],
      ['Statistiky', 'Statistiky'],
      ['Peněžní tok', 'Peněžní tok'],
      ['Kalendář výdajů', 'Kalendář výdajů'],
      ['Kategorie', 'Kategorie'],
      ['Štítky', 'Štítky'],
      ['Skupiny', 'Skupiny'],
      ['Pokladničky', 'Pokladničky'],
      ['Pravidelné platby', 'Pravidelné platby'],
      ['Šablony', 'Šablony'],
      ['Opakované transakce', 'Opakované transakce'],
      ['Pravidla', 'Pravidla'],
      ['Import výpisu', 'Import výpisu'],
      ['Účtenky', 'Účtenky'],
      ['Export transakcí', 'Export transakcí do CSV'],
      ['Nastavení', 'Nastavení'],
      ['O aplikaci', 'O aplikaci'],
      ['Přehled', 'Přehled'],
    ];
    for (const [link, heading] of items) {
      await nav(page).getByRole('link', { name: link, exact: true }).click();
      await expect(title(page, heading)).toBeVisible();
      await expect(nav(page).getByRole('link', { name: link, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);
      // Every item is one click away: its screen needs no back arrow.
      await expect(page.getByRole('banner').getByRole('button', { name: 'Zpět' })).toHaveCount(0);
    }

    // Sub-pages highlight their section.
    await go(page, '/rules/new');
    await expect(title(page, 'Nové pravidlo')).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Pravidla', exact: true })).toHaveAttribute('aria-current', 'page');
    await go(page, '/categories');
    await page.getByRole('main').getByRole('button', { name: /^Potraviny \d[\d\s]*,\d\d\sKč/ }).click();
    await expect(title(page, 'Potraviny')).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Kategorie', exact: true })).toHaveAttribute('aria-current', 'page');
    // The More page is still reachable by its address.
    await go(page, '/more');
    await expect(title(page, 'Více')).toBeVisible();
  });

  test('the side menu starts at 1100 px, below it the rail returns', async ({ page }) => {
    await page.setViewportSize({ width: 1099, height: 900 });
    await openDemo(page, '/transactions');
    await expect(nav(page).getByRole('link', { name: 'Více' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Kategorie' })).toHaveCount(0);
    // Below 1100 px the detail replaces the list, as on a tablet today.
    const row = anyTxRow(page.getByRole('main')).first();
    const name = await rowName(row);
    await row.click();
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Hledat transakce' })).toHaveCount(0);
    await expect(page.getByText('Vyberte transakci')).toHaveCount(0);

    // From 1100 px the list comes back beside the same detail.
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(nav(page).getByRole('link', { name: 'Kategorie' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: 'Více' })).toHaveCount(0);
    await expect(list(page, 'Transakce').getByRole('searchbox', { name: 'Hledat transakce' })).toBeVisible();
    await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
    await expect(txRow(list(page, 'Transakce'), name).first()).toHaveAttribute('aria-current', 'true');
  });

  test('a transaction opens beside the list, which keeps its filters', async ({ page }, info) => {
    await openDemo(page, '/transactions');
    // The transaction table takes the whole width while nothing is open (no empty pane).
    await expect(page.getByRole('table', { name: 'Transakce' })).toBeVisible();
    await expect(page.getByText('Vyberte transakci')).toHaveCount(0);
    await expect(page).toHaveTitle('Transakce · Lampyris');

    const rows = anyTxRow(page.getByRole('main'));
    const first = rows.first();
    const firstName = await rowName(first);
    await first.click();
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    const detail = page.getByRole('main');
    await expect(detail.getByRole('heading', { name: firstName, level: 2 })).toBeVisible();
    // The list stays: a region named by its title (the detail's title is the page's h1).
    await expect(list(page, 'Transakce')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Transakce', level: 2 }).first()).toBeVisible();
    await expect(txRow(list(page, 'Transakce'), firstName).first()).toHaveAttribute('aria-current', 'true');
    await expect(page).toHaveTitle(`${firstName} · Lampyris`);
    await page.screenshot({ path: info.outputPath('desktop-transactions-detail.png') });

    // Another row replaces the detail; the previous one is no longer highlighted.
    const second = anyTxRow(list(page, 'Transakce')).nth(3);
    const secondName = await rowName(second);
    await second.click();
    await expect(page.getByRole('main').getByRole('heading', { name: secondName, level: 2 })).toBeVisible();
    await expect(second).toHaveAttribute('aria-current', 'true');
    await expect(list(page, 'Transakce').locator('[aria-current="true"]')).toHaveCount(1);

    // Zavřít (X) at the end of the detail's top bar clears the pane.
    await topBar(page).getByRole('button', { name: 'Zavřít' }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(page.getByRole('region', { name: 'Transakce' })).toHaveCount(0);
    await expect(page).toHaveTitle('Transakce · Lampyris');

    // A search stays in the list while a detail is open (the URL is the detail's).
    await page.getByRole('searchbox', { name: 'Hledat transakce' }).fill('Pečivo');
    await expect(page).toHaveURL(/q=/);
    await expect(anyTxRow(page.getByRole('main')).filter({ hasNotText: 'Pečivo' })).toHaveCount(0);
    await anyTxRow(page.getByRole('main')).first().click();
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(list(page, 'Transakce').getByRole('searchbox', { name: 'Hledat transakce' })).toHaveValue('Pečivo');
    await expect(anyTxRow(list(page, 'Transakce')).first()).toBeVisible();
    await expect(anyTxRow(list(page, 'Transakce')).filter({ hasNotText: 'Pečivo' })).toHaveCount(0);
    // Closing keeps the list's search.
    await topBar(page).getByRole('button', { name: 'Zavřít' }).click();
    await expect(page).toHaveURL(/\/transactions\?q=/);
  });

  test('deleting a transaction beside the list clears the pane', async ({ page }) => {
    await openDemo(page, '/transactions');
    await nav(page).getByRole('link', { name: 'Přidat transakci' }).click();
    await page.getByLabel('Částka', { exact: true }).fill('321');
    await fillCombo(page, 'Popis', 'E2E smazat vedle seznamu');
    await pickAccount(page, 'Z účtu', 'Běžný účet');
    await fillCombo(page, 'Komu', 'Kavárna Kotva');
    await save(page).click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'E2E smazat vedle seznamu', level: 2 })).toBeVisible();
    await expect(txRow(list(page, 'Transakce'), 'E2E smazat vedle seznamu')).toHaveAttribute('aria-current', 'true');

    await topBar(page).getByRole('button', { name: 'Další možnosti' }).click();
    await page.getByRole('menuitem', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat transakci?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect(snackbar(page)).toContainText('Transakce byla smazána.');
    await expect(page.getByRole('region', { name: 'Transakce' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(txRow(page, 'E2E smazat vedle seznamu')).toHaveCount(0);
  });

  test('the editor opens in the pane next to the list and keeps unsaved changes safe', async ({ page }, info) => {
    await openDemo(page, '/transactions');
    await nav(page).getByRole('link', { name: 'Přidat transakci' }).click();
    await expect(page).toHaveURL(/\/transactions\/new$/);
    await expect(title(page, 'Nový výdaj')).toBeVisible();
    await expect(list(page, 'Transakce')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Editor transakce' })).toHaveCount(0);
    await expect(nav(page).getByRole('link', { name: 'Transakce', exact: true })).toHaveAttribute('aria-current', 'page');

    // A row of the list while the form has changes: the editor asks first.
    await page.getByLabel('Částka', { exact: true }).fill('55');
    await page.screenshot({ path: info.outputPath('desktop-editor-pane.png') });
    await anyTxRow(list(page, 'Transakce')).first().click();
    const discard = page.getByRole('dialog', { name: 'Zahodit změny?' });
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: 'Pokračovat v úpravách' }).click();
    await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('55');

    await fillCombo(page, 'Popis', 'E2E editor v panelu');
    await pickAccount(page, 'Z účtu', 'Běžný účet');
    await fillCombo(page, 'Komu', 'Kavárna Kotva');
    await save(page).click();
    // After saving, the pane shows the saved transaction, which the list highlights.
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(page.getByRole('main').getByRole('heading', { name: 'E2E editor v panelu', level: 2 })).toBeVisible();
    await expect(txRow(list(page, 'Transakce'), 'E2E editor v panelu')).toHaveAttribute('aria-current', 'true');

    // Editing opens in the pane as well, and closing returns to the detail.
    await topBar(page).getByRole('button', { name: 'Upravit' }).click();
    await expect(title(page, 'Upravit transakci')).toBeVisible();
    await expect(list(page, 'Transakce')).toBeVisible();
    await topBar(page).getByRole('button', { name: 'Zavřít' }).click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'E2E editor v panelu', level: 2 })).toBeVisible();
  });

  test('from another screen the editor slides in as a side sheet', async ({ page }, info) => {
    await openDemo(page);
    await nav(page).getByRole('link', { name: 'Přidat transakci' }).click();
    const sheet = page.getByRole('dialog', { name: 'Editor transakce' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Nový výdaj', level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/\/transactions\/new$/);
    // The dashboard stays visible behind it, out of reach until the sheet closes.
    await expect(page.locator('.lp-shell-main')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.lp-shell-main h1', { hasText: 'Přehled' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('desktop-editor-sheet.png') });

    // Nothing typed: the X closes it right away.
    await sheet.getByRole('button', { name: 'Zavřít' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(title(page, 'Přehled')).toBeVisible();

    // With changes, a click beside the sheet asks first.
    await nav(page).getByRole('link', { name: 'Přidat transakci' }).click();
    await sheet.getByLabel('Částka', { exact: true }).fill('55');
    await page.mouse.click(200, 450);
    const discard = page.getByRole('dialog', { name: 'Zahodit změny?' });
    await discard.getByRole('button', { name: 'Zahodit' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(title(page, 'Přehled')).toBeVisible();

    // From an account's detail: the account is preselected, the account stays behind the sheet.
    await go(page, '/accounts');
    await page.getByRole('main').getByRole('button', { name: /^Běžný účet/ }).click();
    await expect(title(page, 'Běžný účet')).toBeVisible();
    await page.getByRole('link', { name: 'Nová transakce' }).click();
    await expect(sheet).toBeVisible();
    await expect(page.locator('.lp-shell-main h1', { hasText: 'Běžný účet' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Z účtu, Běžný účet' })).toBeVisible();
    await sheet.getByLabel('Částka', { exact: true }).fill('12');
    await fillCombo(page, 'Popis', 'E2E z boční karty', sheet);
    await fillCombo(page, 'Komu', 'Kavárna Kotva', sheet);
    await sheet.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
    // Saved: the transaction's detail beside the transaction list.
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(page.getByRole('main').getByRole('heading', { name: 'E2E z boční karty', level: 2 })).toBeVisible();
    await expect(txRow(list(page, 'Transakce'), 'E2E z boční karty')).toHaveAttribute('aria-current', 'true');
  });

  test('accounts, budgets and rules open beside their lists', async ({ page }, info) => {
    await openDemo(page, '/accounts');
    await expect(page.getByText('Vyberte účet')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: /^Běžný účet/ }).click();
    await expect(title(page, 'Běžný účet')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Vývoj zůstatku' })).toBeVisible();
    const accounts = list(page, 'Účty');
    await expect(accounts.getByRole('tablist', { name: 'Účty' })).toBeVisible();
    await expect(accounts.getByRole('button', { name: /^Běžný účet/ })).toHaveAttribute('aria-current', 'true');
    // The list's tab stays while a detail is open.
    await accounts.getByRole('tab', { name: 'Závazky' }).click();
    await expect(page).toHaveURL(/\/accounts\?tab=liabilities$/);
    await page.getByRole('main').getByRole('button', { name: /^Hypotéka/ }).click();
    await expect(title(page, 'Hypotéka')).toBeVisible();
    await expect(list(page, 'Účty').getByRole('tab', { name: 'Závazky' })).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: info.outputPath('desktop-accounts-detail.png') });
    // The account editor opens in the pane too.
    await topBar(page).getByRole('button', { name: 'Upravit účet' }).click();
    await expect(title(page, 'Upravit účet')).toBeVisible();
    await expect(list(page, 'Účty')).toBeVisible();
    await topBar(page).getByRole('button', { name: 'Zavřít' }).click();
    await expect(title(page, 'Hypotéka')).toBeVisible();

    await go(page, '/budgets');
    await expect(page.getByText('Vyberte rozpočet')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: /^Doprava \d[\d\s]*,\d\d\sKč/ }).click();
    await expect(title(page, 'Doprava')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Průběh čerpání' })).toBeVisible();
    await expect(list(page, 'Rozpočty').getByRole('button', { name: /^Doprava \d[\d\s]*,\d\d\sKč/ })).toHaveAttribute('aria-current', 'true');
    await page.screenshot({ path: info.outputPath('desktop-budgets-detail.png') });

    await go(page, '/rules');
    await expect(page.getByText('Vyberte pravidlo')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: /^Pekárna Když/ }).click();
    await expect(title(page, 'Upravit pravidlo')).toBeVisible();
    await expect(list(page, 'Pravidla').getByRole('button', { name: /^Pekárna Když/ })).toHaveAttribute('aria-current', 'true');
    await page.screenshot({ path: info.outputPath('desktop-rules-editor.png') });
    await topBar(page).getByRole('button', { name: 'Zavřít' }).click();
    await expect(page.getByText('Vyberte pravidlo')).toBeVisible();
  });
});

test('phones keep the list and the detail on separate screens', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page, '/transactions');
  await expect(page.getByText('Vyberte transakci')).toHaveCount(0);
  await expect(nav(page).getByRole('link', { name: 'Více' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('phone-transactions.png') });
  const row = anyTxRow(page.getByRole('main')).first();
  const name = await rowName(row);
  await row.click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Hledat transakce' })).toHaveCount(0);
  await expect(nav(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('phone-transaction-detail.png') });
  await page.getByRole('button', { name: 'Zpět' }).click();
  await expect(title(page, 'Transakce')).toBeVisible();
});
