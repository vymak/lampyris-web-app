/*
 * Quick search (Ctrl+K command palette) and the keyboard shortcuts (web only, src/screens/palette, src/ui/hotkeys.ts):
 * opening it, searching records, transactions and actions, the shortcuts /, N, G then T, Esc, Ctrl+Enter, ↑/↓ in
 * the table and the "?" help. On a phone the magnifier on the Overview opens it.
 */
import type { Page } from '@playwright/test';
import { test, expect, openDemo, title, anyTxRow, fillCombo, pickAccount, topBar, isDesktop, isMobile } from './demo';

const palette = (page: Page) => page.getByRole('dialog', { name: 'Rychlé hledání' });
const field = (page: Page) => palette(page).getByRole('combobox', { name: 'Rychlé hledání' });
const group = (page: Page, name: string) => palette(page).getByRole('group', { name, exact: true });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Lampyris' }).filter({ visible: true });

async function openPalette(page: Page, query?: string) {
  await page.keyboard.press('Control+k');
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  if (query !== undefined) await field(page).fill(query);
}

test.describe('desktop', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(!isDesktop(info), 'keyboard shortcuts on desktop');
  });

  test('Ctrl+K and the side menu button open the palette, Esc closes it', async ({ page }, info) => {
    await openDemo(page);
    await openPalette(page);
    // Empty: the actions and the side menu's pages, each action with its shortcut.
    await expect(group(page, 'Akce').getByRole('option', { name: /^Nový výdaj/ }).locator('kbd')).toHaveText(['N']);
    await expect(group(page, 'Přejít na').getByRole('option', { name: /^Transakce/ }).locator('kbd')).toHaveText(['G', 'T']);
    await expect(field(page)).toHaveAttribute('aria-activedescendant', /.+/);
    await expect(palette(page).getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: info.outputPath('palette-empty.png') });
    await page.keyboard.press('Escape');
    await expect(palette(page)).toHaveCount(0);

    await nav(page).getByRole('button', { name: /^Hledat/ }).click();
    await expect(palette(page)).toBeVisible();
    // Ctrl+K again closes it too.
    await page.keyboard.press('Control+k');
    await expect(palette(page)).toHaveCount(0);
  });

  test('finds an account and a category without diacritics and opens them', async ({ page }, info) => {
    await openDemo(page);
    await openPalette(page, 'bezny');
    const account = group(page, 'Účty').getByRole('option', { name: /^Běžný účet/ });
    await expect(account).toBeVisible();
    await expect(account.locator('mark')).toHaveText('Běžný');
    // The balance is shown.
    await expect(account).toContainText(/\d,\d\d\sKč/);
    await expect(palette(page).getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: info.outputPath('palette-account.png') });
    await page.keyboard.press('Enter');
    await expect(palette(page)).toHaveCount(0);
    await expect(title(page, 'Běžný účet')).toBeVisible();

    await openPalette(page, 'potrav');
    await group(page, 'Kategorie').getByRole('option', { name: /^Potraviny/ }).click();
    await expect(title(page, 'Potraviny')).toBeVisible();

    // Both are remembered as recent items.
    await openPalette(page);
    await expect(group(page, 'Nedávné').getByRole('option')).toHaveCount(2);
    await expect(group(page, 'Nedávné').getByRole('option').first()).toContainText('Potraviny');
  });

  test('searches transactions with the server search and shows all results', async ({ page }, info) => {
    await openDemo(page);
    await openPalette(page, 'Splátka hypotéky');
    const transactions = group(page, 'Transakce');
    await expect(transactions.getByRole('option', { name: /^Splátka hypotéky/ }).first()).toBeVisible();
    await expect(transactions.getByRole('option', { name: /^Zobrazit všechny výsledky/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath('palette-transactions.png') });

    // Shift+Tab jumps to the previous group (from the first one around to the transactions, always the last), the
    // arrows move by one.
    await page.keyboard.press('Shift+Tab');
    await expect(transactions.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(transactions.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
    await expect(transactions.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(page.getByRole('main').getByRole('heading', { name: 'Splátka hypotéky', level: 2 })).toBeVisible();

    // Firefly III search syntax works as typed; "show all" opens the list with ?q=.
    await openPalette(page, 'category:Potraviny');
    await group(page, 'Transakce').getByRole('option', { name: /^Zobrazit všechny výsledky/ }).click();
    await expect(page).toHaveURL(/\/transactions\?q=category%3APotraviny$/);
    await expect(page.getByRole('searchbox', { name: 'Hledat transakce' })).toHaveValue('category:Potraviny');
    await expect(anyTxRow(page.getByRole('main')).first()).toBeVisible();
  });

  test('runs actions: a new transfer, hide amounts, the theme', async ({ page }) => {
    await openDemo(page);
    await openPalette(page, 'prevod');
    await group(page, 'Akce').getByRole('option', { name: /^Nový převod/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Editor transakce' });
    await expect(sheet.getByRole('heading', { name: 'Nový převod', level: 1 })).toBeVisible();
    // Esc leaves the amount field first, then closes the sheet (nothing typed: no question).
    await expect(sheet.getByLabel('Částka', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheet.getByLabel('Částka', { exact: true })).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(title(page, 'Přehled')).toBeVisible();

    await openPalette(page, 'skryt');
    await palette(page).getByRole('option', { name: /^Skrýt částky/ }).click();
    await expect(page.getByRole('button', { name: 'Zobrazit částky' })).toBeVisible();
    // The palette respects Hide amounts.
    await openPalette(page, 'bezny');
    const account = group(page, 'Účty').getByRole('option', { name: /^Běžný účet/ });
    await expect(account).toBeVisible();
    await expect(account).not.toContainText(/\d,\d\d/);
    await field(page).fill('zobrazit castky');
    await palette(page).getByRole('option', { name: /^Zobrazit částky/ }).click();
    await expect(page.getByRole('button', { name: 'Skrýt částky' })).toBeVisible();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await openPalette(page, 'motiv');
    await palette(page).getByRole('option', { name: /^Přepnout motiv/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('/ focuses the list search, N opens the editor, G then T/U/R/P navigate, ? shows the help', async ({ page }, info) => {
    await openDemo(page, '/transactions');
    await page.keyboard.press('/');
    const search = page.getByRole('searchbox', { name: 'Hledat transakce' });
    await expect(search).toBeFocused();
    // Typing into a field is not a shortcut.
    await page.keyboard.type('ng');
    await expect(search).toHaveValue('ng');
    await expect(title(page, 'Nový výdaj')).toHaveCount(0);
    await search.fill('');
    await search.blur();

    await page.keyboard.press('n');
    await expect(title(page, 'Nový výdaj')).toBeVisible();
    await expect(page.getByLabel('Částka', { exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(title(page, 'Nový výdaj')).toHaveCount(0);

    for (const [key, heading, url] of [
      ['u', 'Účty', /\/accounts$/],
      ['r', 'Rozpočty', /\/budgets$/],
      ['p', 'Přehled', /\/$/],
      ['t', 'Transakce', /\/transactions$/],
    ] as const) {
      await page.keyboard.press('g');
      await page.keyboard.press(key);
      await expect(page).toHaveURL(url);
      await expect(title(page, heading)).toBeVisible();
    }

    // Without a list search, / opens the palette.
    await page.keyboard.press('g');
    await page.keyboard.press('p');
    await expect(title(page, 'Přehled')).toBeVisible();
    await page.keyboard.press('/');
    await expect(palette(page)).toBeVisible();
    // Shortcuts are off while a dialog is open: N types into the field.
    await page.keyboard.type('n');
    await expect(field(page)).toHaveValue('n');
    await page.keyboard.press('Escape');

    await page.keyboard.press('?');
    const help = page.getByRole('dialog', { name: 'Klávesové zkratky' });
    await expect(help).toBeVisible();
    await expect(help).toContainText('Otevřít rychlé hledání');
    await expect(help).toContainText('Ctrl');
    await expect(help).toContainText('Uložit v editoru');
    await page.screenshot({ path: info.outputPath('shortcuts-help.png') });
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);

    // Also from the palette and from Settings.
    await openPalette(page, 'zkratky');
    await palette(page).getByRole('option', { name: /^Klávesové zkratky/ }).click();
    await expect(help).toBeVisible();
    await help.getByRole('button', { name: 'Zavřít' }).click();
    await nav(page).getByRole('link', { name: 'Nastavení', exact: true }).click();
    await page.getByRole('button', { name: /^Klávesové zkratky/ }).click();
    await expect(help).toBeVisible();
  });

  test('Esc closes the pane, but a dialog over it first', async ({ page }) => {
    await openDemo(page, '/transactions');
    await anyTxRow(page.getByRole('main')).first().click();
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(topBar(page).getByRole('button', { name: 'Zavřít' })).toBeVisible();

    // The palette over the pane: Esc closes only the palette.
    await openPalette(page);
    await page.keyboard.press('Escape');
    await expect(palette(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/transactions\/\d+$/);

    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(page.getByRole('region', { name: 'Transakce' })).toHaveCount(0);
  });

  test('↑/↓ move between the table rows and Enter opens one', async ({ page }) => {
    await openDemo(page, '/transactions');
    const rows = page.locator('.txt-open');
    await expect(rows.nth(2)).toBeVisible();
    await page.keyboard.press('/');
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(0)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(2)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(rows.nth(1)).toBeFocused();
    const name = (await rows.nth(1).getAttribute('aria-label'))!.replace(/, Otevřít detail$/, '');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
    await expect(page.getByRole('main').getByRole('heading', { name, level: 2 })).toBeVisible();
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
  });

  test('Ctrl+Enter saves a new transaction', async ({ page }) => {
    await openDemo(page, '/transactions');
    await page.keyboard.press('n');
    await expect(title(page, 'Nový výdaj')).toBeVisible();
    // Not saveable yet: nothing happens.
    await page.keyboard.press('Control+Enter');
    await expect(title(page, 'Nový výdaj')).toBeVisible();
    await page.getByLabel('Částka', { exact: true }).fill('123');
    await fillCombo(page, 'Popis', 'E2E uloženo zkratkou');
    await pickAccount(page, 'Z účtu', 'Běžný účet');
    await fillCombo(page, 'Komu', 'Kavárna Kotva');
    await page.getByLabel('Částka', { exact: true }).focus();
    await page.keyboard.press('Control+Enter');
    await expect(page.getByRole('main').getByRole('heading', { name: 'E2E uloženo zkratkou', level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/\/transactions\/\d+$/);
  });
});

test('on a phone the magnifier on the Overview opens the palette', async ({ page }, info) => {
  test.skip(!isMobile(info), 'phone layout');
  await openDemo(page);
  await topBar(page).getByRole('button', { name: 'Rychlé hledání' }).click();
  await expect(palette(page)).toBeVisible();
  await page.screenshot({ path: info.outputPath('palette-mobile.png') });
  await palette(page).getByRole('button', { name: 'Zavřít' }).click();
  await expect(palette(page)).toHaveCount(0);

  await topBar(page).getByRole('button', { name: 'Rychlé hledání' }).click();
  await field(page).fill('potraviny');
  await group(page, 'Kategorie').getByRole('option', { name: /^Potraviny/ }).click();
  await expect(title(page, 'Potraviny')).toBeVisible();
});
