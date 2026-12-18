/*
 * The transaction table on desktop (≥ 1100 px, web only): columns and sorting of the loaded rows, inline edits of
 * category, budget and tags, multi-selection (shift range, all loaded, Esc) and the bulk actions with their
 * confirmation, progress and result, checked in the list and in the account balance. Phones keep the Android list
 * (transactions.spec.ts, layout.spec.ts).
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect, openDemo, go, txRow, anyTxRow, isDesktop, createWithdrawal, accountBalance } from './demo';

test.beforeEach(({ page: _page }, info) => {
  test.skip(!isDesktop(info), 'the table is desktop only');
});

const table = (page: Page) => page.getByRole('table', { name: 'Transakce' });
/** The table row of the transaction [name]. */
const row = (page: Page, name: string) => table(page).getByRole('row').filter({ has: txRow(page, name) });
const header = (page: Page, name: string) => table(page).getByRole('columnheader', { name, exact: true });
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Hromadné úpravy' });

/** The amounts of the rows in the order shown (any currency). */
async function shownAmounts(page: Page): Promise<number[]> {
  const texts = await table(page).locator('.txt-amount-main').allInnerTexts();
  return texts.map((text) => {
    const m = /([-+−]?\d{1,3}(?:\s\d{3})*,\d{2})/.exec(text);
    if (!m) throw new Error(`no amount in "${text}"`);
    return Number(m[1].replace(/\s/g, '').replace('−', '-').replace(',', '.'));
  });
}

async function rowNames(page: Page): Promise<string[]> {
  const labels = await anyTxRow(table(page)).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  return labels.map((l) => l.replace(/, Otevřít detail$/, ''));
}

const isSorted = (values: number[], dir: 'asc' | 'desc') => values.every((v, i) => i === 0 || (dir === 'asc' ? values[i - 1] <= v : values[i - 1] >= v));

async function search(page: Page, text: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Hledat transakce' }).fill(text);
  await expect(page).toHaveURL(/q=/);
}

async function bulk(page: Page, action: string): Promise<Locator> {
  await toolbar(page).getByRole('button', { name: action, exact: true }).click();
  return page.getByRole('dialog').last();
}

test('the table shows the columns and sorts the loaded rows', async ({ page }, info) => {
  await openDemo(page, '/transactions');
  await expect(table(page)).toBeVisible();
  for (const name of ['Datum', 'Popis', 'Protistrana', 'Kategorie', 'Rozpočet', 'Štítky', 'Částka']) await expect(header(page, name)).toBeVisible();
  // The server's order (newest first) with day separators and their totals.
  await expect(header(page, 'Datum')).toHaveAttribute('aria-sort', 'descending');
  await expect(table(page).getByRole('heading', { name: 'Dnes', level: 2 })).toBeVisible();
  await expect(table(page).getByText(/^Bilance dne: /).first()).toBeAttached();
  await page.screenshot({ path: info.outputPath('table-1366.png') });

  // Amount: largest first, then smallest first, then the server's order again.
  await header(page, 'Částka').getByRole('button').click();
  await expect(header(page, 'Částka')).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByText(/^Seřazeny jsou jen načtené transakce \(\d+\)/)).toBeVisible();
  await expect(table(page).getByRole('heading', { name: 'Dnes' })).toHaveCount(0);
  expect(isSorted(await shownAmounts(page), 'desc')).toBe(true);
  // The server cannot sort: "Seřadit všechny" loads the remaining pages and sorts them all.
  const loadedBefore = (await shownAmounts(page)).length;
  await page.getByRole('button', { name: 'Seřadit všechny' }).click();
  await expect(page.getByText(/^Seřazeny jsou všechny transakce podle filtrů \(\d+\)/)).toBeVisible({ timeout: 30_000 });
  expect((await shownAmounts(page)).length).toBeGreaterThan(loadedBefore);
  expect(isSorted(await shownAmounts(page), 'desc')).toBe(true);
  await page.screenshot({ path: info.outputPath('table-sorted-amount.png') });
  await header(page, 'Částka').getByRole('button').click();
  await expect(header(page, 'Částka')).toHaveAttribute('aria-sort', 'ascending');
  expect(isSorted(await shownAmounts(page), 'asc')).toBe(true);
  await header(page, 'Částka').getByRole('button').click();
  await expect(header(page, 'Částka')).toHaveAttribute('aria-sort', 'none');
  await expect(header(page, 'Datum')).toHaveAttribute('aria-sort', 'descending');
  await expect(table(page).getByRole('heading', { name: 'Dnes', level: 2 })).toBeVisible();

  // Description: by the Czech collation; "Výchozí pořadí" returns to the server's order.
  const serverOrder = await rowNames(page);
  await header(page, 'Popis').getByRole('button').click();
  await expect(header(page, 'Popis')).toHaveAttribute('aria-sort', 'ascending');
  const names = await rowNames(page);
  const collator = new Intl.Collator('cs', { sensitivity: 'base', numeric: true });
  expect(names.every((n, i) => i === 0 || collator.compare(names[i - 1], n) <= 0)).toBe(true);
  await page.getByRole('button', { name: 'Výchozí pořadí' }).click();
  expect(await rowNames(page)).toEqual(serverOrder);

  // Dates oldest first: the day separators stay.
  await header(page, 'Datum').getByRole('button').click();
  await expect(header(page, 'Datum')).toHaveAttribute('aria-sort', 'ascending');
  await expect(table(page).getByRole('heading', { level: 2 }).first()).toBeVisible();

  // With a detail open the table is narrower and leaves out the less important columns.
  await anyTxRow(table(page)).first().click();
  await expect(page).toHaveURL(/\/transactions\/\d+$/);
  await expect(header(page, 'Štítky')).toHaveCount(0);
  await expect(header(page, 'Popis')).toBeVisible();
  await expect(header(page, 'Částka')).toBeVisible();
  await expect(table(page).locator('[aria-current="true"]')).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('table-with-detail.png') });
});

test('category, budget and tags edit in place', async ({ page }, info) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '87', description: 'E2E tabulka inline' });
  await go(page, '/transactions');
  const r = row(page, 'E2E tabulka inline');
  await expect(r).toHaveCount(1);

  // Category: type a new one, Enter saves, the cell shows it at once.
  await r.getByRole('button', { name: 'Kategorie: Bez kategorie', exact: true }).click();
  const popover = page.getByRole('dialog', { name: 'Upravit kategorii' });
  await expect(popover).toBeVisible();
  await popover.getByRole('combobox', { name: 'Kategorie' }).fill('E2E Inline kategorie');
  await expect(popover.getByText('Nová kategorie, Firefly III ji vytvoří')).toBeVisible();
  await page.screenshot({ path: info.outputPath('table-inline-category.png') });
  await popover.getByRole('combobox', { name: 'Kategorie' }).press('Enter');
  await expect(popover).toHaveCount(0);
  await expect(r.getByRole('button', { name: 'Kategorie: E2E Inline kategorie', exact: true })).toBeVisible();

  // Esc cancels without a change.
  await r.getByRole('button', { name: 'Kategorie: E2E Inline kategorie', exact: true }).click();
  await popover.getByRole('combobox', { name: 'Kategorie' }).fill('Něco jiného');
  await popover.getByRole('combobox', { name: 'Kategorie' }).press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(r.getByRole('button', { name: 'Kategorie: E2E Inline kategorie', exact: true })).toBeFocused();

  // Budget: typing picks the first match.
  await r.getByRole('button', { name: 'Rozpočet: Bez rozpočtu', exact: true }).click();
  const budget = page.getByRole('dialog', { name: 'Upravit rozpočet' });
  await budget.getByRole('combobox', { name: 'Rozpočet' }).fill('dopr');
  await expect(budget.getByRole('option', { name: 'Doprava' })).toHaveAttribute('aria-selected', 'true');
  await budget.getByRole('combobox', { name: 'Rozpočet' }).press('Enter');
  await expect(r.getByRole('button', { name: 'Rozpočet: Doprava', exact: true })).toBeVisible();

  // Tags: Enter adds a tag, Enter in the empty field saves.
  await r.getByRole('button', { name: 'Štítky: Bez štítků', exact: true }).click();
  const tags = page.getByRole('dialog', { name: 'Upravit štítky' });
  const tagInput = tags.getByRole('combobox', { name: 'Přidat štítek' });
  await tagInput.fill('e2e-tabulka');
  await tagInput.press('Enter');
  await expect(tags.getByRole('button', { name: 'Odebrat štítek e2e-tabulka' })).toBeVisible();
  await tagInput.press('Enter');
  await expect(r.getByRole('button', { name: 'Štítky: e2e-tabulka', exact: true })).toBeVisible();

  // The detail shows what was saved.
  await txRow(table(page), 'E2E tabulka inline').click();
  const detail = page.getByRole('main');
  await expect(detail.getByRole('heading', { name: 'E2E tabulka inline', level: 2 })).toBeVisible();
  await expect(detail.getByText('E2E Inline kategorie')).toBeVisible();
  await expect(detail.getByText('Doprava').first()).toBeVisible();
  await expect(detail.getByText('e2e-tabulka')).toBeVisible();
});

test('a split group with different categories opens its detail instead of editing', async ({ page }) => {
  await openDemo(page, '/transactions');
  const many = table(page).getByRole('button', { name: 'Kategorie: Více kategorií (otevře detail)', exact: true }).first();
  test.skip((await many.count()) === 0, 'no split group with different categories on the first page');
  await many.click();
  await expect(page).toHaveURL(/\/transactions\/\d+$/);
  await expect(page.getByRole('dialog', { name: 'Upravit kategorii' })).toHaveCount(0);
});

test('rows are selected and changed or deleted in bulk', async ({ page }, info) => {
  await openDemo(page, '/transactions');
  for (const [i, amount] of [[1, '100'], [2, '200'], [3, '300']] as const) await createWithdrawal(page, { amount, description: `E2E hromadně ${i}` });
  const before = await accountBalance(page, 'Běžný účet');
  await go(page, '/transactions');
  await search(page, 'E2E hromadně');
  await expect(anyTxRow(table(page))).toHaveCount(3);

  // A click and a shift-click select the range; Esc clears it.
  await page.getByRole('checkbox', { name: 'Vybrat: E2E hromadně 3' }).click();
  await page.getByRole('checkbox', { name: 'Vybrat: E2E hromadně 1' }).click({ modifiers: ['Shift'] });
  await expect(toolbar(page)).toContainText('Vybráno: 3');
  await expect(page.getByRole('checkbox', { name: 'Vybrat: E2E hromadně 2' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Vybrat: E2E hromadně 2' })).not.toBeChecked();

  // Select all loaded, set a category.
  await page.getByRole('checkbox', { name: 'Vybrat všechny načtené transakce' }).check();
  await expect(toolbar(page)).toContainText('Vybráno: 3');
  await page.screenshot({ path: info.outputPath('table-selection.png') });
  let dialog = await bulk(page, 'Nastavit kategorii');
  await dialog.getByRole('combobox', { name: 'Kategorie' }).fill('E2E Hromadná kategorie');
  await expect(dialog.getByText('Kategorie „E2E Hromadná kategorie“ se nastaví u vybraných transakcí (3)')).toBeVisible();
  await page.screenshot({ path: info.outputPath('table-bulk-dialog.png') });
  await dialog.getByRole('button', { name: 'Použít' }).click();
  dialog = page.getByRole('dialog', { name: 'Výsledek hromadné úpravy' });
  await expect(dialog.getByText('Upraveno: 3')).toBeVisible();
  await dialog.getByRole('button', { name: 'Zavřít' }).click();
  await expect(toolbar(page)).toHaveCount(0);
  for (const i of [1, 2, 3]) await expect(row(page, `E2E hromadně ${i}`).getByRole('button', { name: 'Kategorie: E2E Hromadná kategorie', exact: true })).toBeVisible();

  // Delete them: always confirmed, irreversible; the rows and the money go.
  await page.getByRole('checkbox', { name: 'Vybrat všechny načtené transakce' }).check();
  dialog = await bulk(page, 'Smazat');
  await expect(dialog).toHaveAccessibleName('Smazat vybrané transakce (3)?');
  await expect(dialog.getByText(/Tuto akci nelze vrátit zpět/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  dialog = page.getByRole('dialog', { name: 'Výsledek mazání' });
  await expect(dialog.getByText('Smazáno: 3')).toBeVisible();
  await dialog.getByRole('button', { name: 'Zavřít' }).click();
  await expect(page.getByRole('heading', { name: 'Nic nenalezeno' })).toBeVisible();
  expect(await accountBalance(page, 'Běžný účet')).toBeCloseTo(before + 600, 2);
  await go(page, '/transactions');
  await expect(txRow(page, 'E2E hromadně 1')).toHaveCount(0);
});

test('a budget skips deposits and the result says why', async ({ page }, info) => {
  await openDemo(page, '/transactions');
  await page.getByRole('group', { name: 'Transakce' }).getByRole('button', { name: 'Příjmy' }).click();
  await expect(anyTxRow(table(page)).first()).toBeVisible();
  const boxes = table(page).getByRole('checkbox', { name: /^Vybrat: / });
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await expect(toolbar(page)).toContainText('Vybráno: 2');

  const dialog = await bulk(page, 'Nastavit rozpočet');
  await dialog.getByLabel('Rozpočet').selectOption({ label: 'Doprava' });
  await expect(dialog.getByText('Rozpočet „Doprava“ se nastaví u výdajů mezi vybranými transakcemi (0 z 2).')).toBeVisible();
  await expect(dialog.getByText('Rozpočty platí jen pro výdaje: příjmy a převody se přeskočí.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Použít' }).click();
  const result = page.getByRole('dialog', { name: 'Výsledek hromadné úpravy' });
  await expect(result.getByText('Upraveno: 0')).toBeVisible();
  await expect(result.getByText('Přeskočeno: 2')).toBeVisible();
  await expect(result.getByText('není výdaj, rozpočet se nenastavuje')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('table-bulk-result.png') });
  await result.getByRole('button', { name: 'Zavřít' }).click();
  // Skipped rows are not kept selected.
  await expect(toolbar(page)).toHaveCount(0);
});
