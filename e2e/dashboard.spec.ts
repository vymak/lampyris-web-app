/* Dashboard: sections, hide amounts, links to details and the quick budget limit dialog. */
import { test, expect, openDemo, go, title, anyTxRow, czkIn } from './demo';

test('the dashboard shows every section', async ({ page }) => {
  await openDemo(page);
  await expect(title(page, 'Přehled')).toBeVisible();
  await expect(page.getByText('Čisté jmění · majetek minus závazky')).toBeVisible();
  for (const section of ['Účty', 'Příjmy a výdaje', 'Tempo výdajů', 'Výdaje podle kategorií', 'Top obchodníci', 'Rozpočty', 'Nadcházející platby', 'Poslední transakce']) {
    await expect(page.getByRole('heading', { name: section, level: 2 })).toBeVisible();
  }
  for (const account of ['Běžný účet', 'Spořicí účet', 'Hotovost', 'Kreditní karta', 'Eurový účet']) {
    await expect(page.getByRole('button', { name: account, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('progressbar', { name: 'Jídlo' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Posilovna Za \d+ d/ })).toBeVisible();
  await expect(anyTxRow(page.getByRole('main')).first()).toBeVisible();
  // The add button opens the editor.
  await page.getByRole('link', { name: 'Přidat' }).click();
  await expect(title(page, 'Nový výdaj')).toBeVisible();
});

test('hide amounts masks every amount until shown again', async ({ page }) => {
  await openDemo(page);
  const checking = page.getByRole('button', { name: 'Běžný účet', exact: true });
  await expect(checking).toContainText(/\d,\d\d\sKč/);
  await page.getByRole('button', { name: 'Skrýt částky' }).click();
  await expect(page.getByRole('button', { name: 'Zobrazit částky' })).toHaveAttribute('aria-pressed', 'true');
  await expect(checking).toContainText('••• Kč');
  await expect(checking).not.toContainText(/\d,\d\d\sKč/);

  // The setting applies everywhere and is the same switch as in Settings.
  await go(page, '/accounts');
  await expect(page.getByRole('main')).toContainText('••• Kč');
  await go(page, '/settings');
  await expect(page.getByRole('switch', { name: 'Skrýt částky' })).toBeChecked();
  await page.getByRole('switch', { name: 'Skrýt částky' }).click();
  await go(page, '/');
  await expect(page.getByRole('button', { name: 'Skrýt částky' })).toBeVisible();
  await expect(checking).toContainText(/\d,\d\d\sKč/);
});

test('cards and section links open their screens', async ({ page }) => {
  await openDemo(page);
  await page.getByRole('button', { name: 'Běžný účet', exact: true }).click();
  await expect(title(page, 'Běžný účet')).toBeVisible();
  await page.getByRole('button', { name: 'Zpět' }).click();

  const section = (name: string) => page.locator('section, div').filter({ has: page.getByRole('heading', { name, level: 2 }) }).last();
  await section('Účty').getByRole('button', { name: 'Vše' }).click();
  await expect(title(page, 'Účty')).toBeVisible();
  await go(page, '/');
  await page.getByRole('button', { name: 'Detail' }).click();
  await expect(title(page, 'Peněžní tok')).toBeVisible();
  await go(page, '/');
  await page.getByRole('button', { name: 'Kalendář' }).click();
  await expect(title(page, 'Kalendář výdajů')).toBeVisible();
  await go(page, '/');
  await section('Výdaje podle kategorií').getByRole('button', { name: 'Vše' }).click();
  await expect(title(page, 'Kategorie')).toBeVisible();
  await go(page, '/');
  await section('Top obchodníci').getByRole('button', { name: 'Vše' }).click();
  await expect(title(page, 'Statistiky')).toBeVisible();
  await go(page, '/');
  await section('Nadcházející platby').getByRole('button', { name: 'Vše' }).click();
  await expect(title(page, 'Pravidelné platby')).toBeVisible();
  await go(page, '/');
  await section('Poslední transakce').getByRole('button', { name: 'Vše' }).click();
  await expect(title(page, 'Transakce')).toBeVisible();
  await go(page, '/');
  await page.getByRole('button', { name: /^Jídlo (Zbývá|Překročeno)/ }).click();
  await expect(title(page, 'Jídlo')).toBeVisible();
  await go(page, '/');
  const first = anyTxRow(page.getByRole('main')).first();
  const name = (await first.getAttribute('aria-label'))!.replace(/, Otevřít detail$/, '');
  await first.click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
});

test('the spending pace can leave out subscriptions', async ({ page }) => {
  await openDemo(page);
  const toggle = page.getByRole('button', { name: 'Bez předplatného' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

test('the quick budget limit dialog changes the limit', async ({ page }) => {
  await openDemo(page);
  const row = page.getByRole('button', { name: /^Domácnost (Zbývá|Překročeno)/ });
  await expect(row).toContainText('z 4 000,00 Kč');
  await page.getByRole('button', { name: 'Upravit limit rozpočtu Domácnost', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Limit rozpočtu' })).toBeVisible();
  await dialog.getByLabel('Částka limitu').fill('5500');
  await dialog.getByRole('button', { name: 'Uložit' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText('z 5 500,00 Kč');
  expect(await czkIn(row)).toBe(5500);
  // The budget screen reads the same limit.
  await go(page, '/budgets');
  await expect(page.getByRole('button', { name: /^Domácnost .* Upravit limit/ })).toContainText('z 5 500,00 Kč');
});
