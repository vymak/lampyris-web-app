/* Transactions list: search, type chips, period filter, paging and the overflow menu. */
import { test, expect, openDemo, title, txRow, anyTxRow } from './demo';

test('the list groups transactions by day', async ({ page }) => {
  await openDemo(page, '/transactions');
  await expect(title(page, 'Transakce')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dnes', level: 2 })).toBeVisible();
  await expect(page.getByText(/^Bilance dne: /).first()).toBeVisible();
  await expect(page.getByRole('group', { name: 'Transakce' }).getByRole('button', { name: 'Vše' })).toHaveAttribute('aria-pressed', 'true');
});

test('search filters the list and can be cleared', async ({ page }) => {
  await openDemo(page, '/transactions');
  const search = page.getByRole('searchbox', { name: 'Hledat transakce' });
  await search.fill('Pečivo');
  await expect(page).toHaveURL(/q=Pe%C4%8Divo|q=Pečivo/);
  const rows = anyTxRow(page.getByRole('main'));
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasNotText: 'Pečivo' })).toHaveCount(0);

  await search.fill('xyzxyz');
  await expect(page.getByRole('heading', { name: 'Nic nenalezeno' })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Zrušit hledání' }).last().click();
  await expect(search).toHaveValue('');
  await expect(rows.first()).toBeVisible();
});

test('type chips show only one transaction type', async ({ page }) => {
  await openDemo(page, '/transactions');
  const main = page.getByRole('main');
  const chips = page.getByRole('group', { name: 'Transakce' });
  const types: [string, string][] = [['Výdaje', 'Výdaj'], ['Příjmy', 'Příjem'], ['Převody', 'Převod']];
  for (const [chip, icon] of types) {
    await chips.getByRole('button', { name: chip }).click();
    await expect(chips.getByRole('button', { name: chip })).toHaveAttribute('aria-pressed', 'true');
    await expect(anyTxRow(main).first()).toBeVisible();
    const others = types.map(([, i]) => i).filter((i) => i !== icon);
    for (const other of others) await expect(anyTxRow(main).getByRole('img', { name: other, exact: true })).toHaveCount(0);
  }
  await chips.getByRole('button', { name: 'Vše' }).click();
  await expect(anyTxRow(main).getByRole('img', { name: 'Výdaj', exact: true }).first()).toBeVisible();
});

test('the period filter limits the list to a month', async ({ page }) => {
  await openDemo(page, '/transactions');
  await page.getByRole('button', { name: 'Filtrovat podle období' }).click();
  await expect(page.getByRole('button', { name: 'Filtrovat podle období' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/period=/);
  const selected = page.getByRole('button', { name: /^Vybrané období: / });
  const current = await selected.innerText();
  await expect(page.getByText('To je vše')).toBeVisible();
  await page.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(selected).not.toHaveText(current);
  await expect(page.getByRole('heading', { name: 'Dnes' })).toHaveCount(0);
  await expect(anyTxRow(page.getByRole('main')).first()).toBeVisible();
  await page.getByRole('button', { name: 'Následující období' }).click();
  await expect(selected).toHaveText(current);
  // Turning the filter off brings the whole history back.
  await page.getByRole('button', { name: 'Filtrovat podle období' }).click();
  await expect(page).not.toHaveURL(/period=/);
});

test('scrolling loads older pages until the end of the history', async ({ page }) => {
  await openDemo(page, '/transactions');
  const rows = anyTxRow(page.getByRole('main'));
  await expect(rows.first()).toBeVisible();
  const firstPage = await rows.count();
  const end = page.getByText('To je vše');
  for (let i = 0; i < 40 && !(await end.isVisible()); i++) {
    await rows.last().scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(250);
  }
  await expect(end).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(firstPage);
});

test('a row opens the detail and the menu opens the export', async ({ page }) => {
  await openDemo(page, '/transactions');
  const row = anyTxRow(page.getByRole('main')).first();
  const name = (await row.getAttribute('aria-label'))!.replace(/, Otevřít detail$/, '');
  await row.click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await page.getByRole('button', { name: 'Zpět' }).click();
  await expect(txRow(page, name).first()).toBeVisible();

  await page.getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Exportovat CSV' }).click();
  await expect(title(page, 'Export transakcí do CSV')).toBeVisible();
});
