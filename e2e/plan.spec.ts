/* Web only: budget planning (months × limits) and the monthly comparison. */
import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { test, expect, openDemo, go, title, isDesktop, isMobile } from './demo';

const limits = (page: Page, budget: string): Locator => page.getByRole('textbox', { name: new RegExp(`^${budget}, limit na `) });
const unsaved = (page: Page) => page.getByRole('main').getByText(/^Neuložené změny: /);

test('limits are planned, filled, confirmed and saved', async ({ page }, info) => {
  await openDemo(page, '/budgets');
  await page.getByRole('button', { name: 'Plánování rozpočtů' }).click();
  await expect(title(page, 'Plánování rozpočtů')).toBeVisible();
  const main = page.getByRole('main');
  const food = limits(page, 'Jídlo');
  await expect(food).toHaveCount(isMobile(info) ? 1 : 3);
  await expect(main).toContainText('Zbývá rozdělit');
  await expect(unsaved(page)).toHaveCount(0);

  // Typing: a sum is worked out, a nonsense stops the saving.
  await food.first().fill('9000+500');
  await food.first().press('Enter');
  await expect(food.first()).toHaveValue(/^9\s500$/);
  await expect(limits(page, 'Doprava').first()).toBeFocused();
  await expect(unsaved(page)).toHaveText('Neuložené změny: 1');
  await limits(page, 'Doprava').first().fill('abc');
  await expect(main.getByText(/^Doprava, .+: /)).toBeVisible();
  await expect(main.getByRole('button', { name: 'Uložit limity' })).toBeDisabled();
  await limits(page, 'Doprava').first().fill('');

  await main.getByRole('button', { name: 'Uložit limity' }).click();
  const dialog = page.getByRole('dialog', { name: 'Uložit limity do Firefly III?' });
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Jídlo' })).toContainText(/→\s*9\s500,00\sKč/);
  await expect(dialog.getByRole('listitem').filter({ hasText: 'Doprava' })).toContainText(/→\s*auto 3\s500,00\sKč/);
  await dialog.getByRole('button', { name: 'Uložit (2)' }).click();
  await expect(page.getByText('Uložené limity: 2')).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(food.first()).toHaveValue(/^9\s500$/);
  await expect(limits(page, 'Doprava').first()).toHaveValue('');

  // The next month copies it.
  await main.getByRole('button', { name: 'Pozdější měsíc' }).click();
  if (!isMobile(info)) await main.getByRole('button', { name: /^Vyplňovat / }).first().click();
  await main.getByRole('button', { name: /^Zkopírovat / }).click();
  await expect(food.first()).toHaveValue(/^9\s500$/);
  await expect(unsaved(page)).toBeVisible();

  // Leaving asks; discarding brings the stored limits back.
  await go(page, '/budgets');
  const leave = page.getByRole('dialog', { name: 'Zahodit změny?' });
  await leave.getByRole('button', { name: 'Pokračovat' }).click();
  await expect(title(page, 'Plánování rozpočtů')).toBeVisible();
  await main.getByRole('button', { name: 'Zahodit' }).click();
  await expect(unsaved(page)).toHaveCount(0);
});

test('the average spending fills a month and the income can be changed', async ({ page }) => {
  await openDemo(page, '/budget-plan');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Podle průměru útrat' }).click();
  await expect(unsaved(page)).toBeVisible();

  const income = main.getByRole('textbox', { name: 'Očekávaný příjem za měsíc' });
  const average = await income.inputValue();
  expect(average).not.toBe('');
  await income.fill('1000');
  await income.blur();
  await expect(income).toHaveValue(/^1\s000$/);
  // More is planned than comes in.
  await expect(main.getByRole(`${(await main.getByRole('table').count()) > 0 ? 'row' : 'listitem'}`).filter({ hasText: 'Zbývá rozdělit' })).toContainText('-');
  await main.getByRole('button', { name: 'Použít průměr' }).click();
  await expect(income).toHaveValue(average);
});

test('categories by month with averages and transactions', async ({ page }, info) => {
  await openDemo(page, '/monthly');
  await expect(title(page, 'Měsíční srovnání')).toBeVisible();
  const table = page.getByRole('table');
  // Name, months, average and (not on a phone) sum.
  await expect(table.getByRole('columnheader')).toHaveCount(isMobile(info) ? 1 + 3 + 1 : 1 + 6 + 2);
  for (const name of ['Výdaje celkem', 'Příjmy', 'Zůstalo']) await expect(table.getByRole('rowheader', { name })).toBeVisible();

  const cell = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Potraviny', exact: true }) }).getByRole('button').first();
  await cell.click();
  await expect(cell).toHaveAttribute('aria-pressed', 'true');
  const detail = page.getByRole('region', { name: 'Vybraná částka' });
  await expect(detail).toContainText('Potraviny, ');
  await expect(detail).toContainText('Z doby před rokem tu nejsou data.');
  await detail.getByRole('button', { name: 'Zobrazit transakce' }).click();
  await expect(page).toHaveURL(/\/categories\/[^/]+\?period=/);
  await expect(page.getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();
});

test('an amount without a category leads to its transactions', async ({ page }) => {
  await openDemo(page, '/monthly');
  const cell = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Bez kategorie', exact: true }) }).getByRole('button').first();
  await cell.click();
  await page.getByRole('region', { name: 'Vybraná částka' }).getByRole('button', { name: 'Zobrazit transakce' }).click();
  await expect(page).toHaveURL(/has_no_category/);
  // Only the few without one, not every expense of the month.
  await expect(page.getByRole('main')).toContainText('Noviny a drobnosti');
  await expect(page.getByRole('main')).not.toContainText('Supermarket Lípa');
});

test('year on year, other rows and older months stay in the address', async ({ page }) => {
  await openDemo(page, '/monthly?months=6');
  const main = page.getByRole('main');
  const table = page.getByRole('table');
  await main.getByRole('group', { name: 'Zobrazení' }).getByRole('button', { name: 'Meziročně' }).click();
  // The demo has only the last months; percentages are checked against a fake server below.
  await expect(main).toContainText('Z doby před rokem tu nejsou žádná data');
  await expect(table).not.toContainText('…');
  await expect(table).not.toContainText('nové');
  await expect(table.getByRole('rowheader', { name: 'Zůstalo' })).toHaveCount(0);

  await main.getByRole('group', { name: 'Řádky' }).getByRole('button', { name: 'Rozpočty' }).click();
  await expect(table.getByRole('rowheader', { name: 'Jídlo', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Následující období' })).toBeDisabled();
  await main.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(page).toHaveURL(/rows=BUDGETS/);
  await expect(page).toHaveURL(/end=\d{4}-\d{2}/);
  await expect(main.getByRole('button', { name: 'Následující období' })).toBeEnabled();
  // Every month shown is over.
  await expect(table.getByRole('columnheader', { name: '*' })).toHaveCount(0);
});

test('the table downloads as CSV', async ({ page }) => {
  await openDemo(page, '/monthly?months=12&rows=MERCHANTS');
  await expect(page.getByRole('table')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Stáhnout jako CSV' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^lampyris-\d{4}-\d{2}_\d{4}-\d{2}\.csv$/);
  const lines = readFileSync(await file.path(), 'utf8').trimEnd().split('\r\n');
  expect(lines[0]).toMatch(/^﻿Obchodníci;\d{4}-\d{2};/);
  expect(lines.every((l) => l.split(';').length === 15)).toBe(true);
  expect(lines.at(-1)).toMatch(/^Zůstalo;/);
});

test('both pages are one click away', async ({ page }, info) => {
  await openDemo(page, isDesktop(info) ? '/' : '/more');
  await page.getByRole('link', { name: /^Plánování rozpočtů/ }).click();
  await expect(title(page, 'Plánování rozpočtů')).toBeVisible();
  if (!isDesktop(info)) await go(page, '/more');
  await page.getByRole('link', { name: /^Měsíční srovnání/ }).click();
  await expect(title(page, 'Měsíční srovnání')).toBeVisible();
});
