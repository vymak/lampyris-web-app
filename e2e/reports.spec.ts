/* Insights, cash flow and the spending calendar. */
import { test, expect, openDemo, title } from './demo';

test('insights switch between merchants, tags and income', async ({ page }) => {
  await openDemo(page, '/insights');
  await expect(title(page, 'Statistiky')).toBeVisible();
  const main = page.getByRole('main');
  const tabs = main.getByRole('group', { name: 'Statistiky' });
  await expect(tabs.getByRole('button', { name: 'Obchodníci' })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('heading', { name: 'Všichni obchodníci' })).toBeVisible();
  await expect(main.getByRole('button', { name: /^Supermarket Lípa / }).first()).toBeVisible();

  await tabs.getByRole('button', { name: 'Štítky' }).click();
  await expect(main.getByRole('heading', { name: 'Výdaje podle štítků' })).toBeVisible();
  await tabs.getByRole('button', { name: 'Příjmy' }).click();
  await expect(main).toContainText('Zaměstnavatel s.r.o.');

  await tabs.getByRole('button', { name: 'Obchodníci' }).click();
  const selected = main.getByRole('button', { name: /^Vybrané období: / });
  const current = await selected.innerText();
  await main.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(selected).not.toHaveText(current);
  await expect(main.getByRole('heading', { name: 'Všichni obchodníci' })).toBeVisible();
});

test('cash flow shows where the money went', async ({ page }) => {
  await openDemo(page, '/cash-flow');
  await expect(title(page, 'Peněžní tok')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('img', { name: /^Diagram toků: / })).toBeVisible();
  for (const heading of ['Zdroje příjmů', 'Kam peníze tekly', 'Utraceno podle rozpočtů']) await expect(main.getByRole('heading', { name: heading })).toBeVisible();
  const by = main.getByRole('group', { name: 'Výdaje podle' });
  await by.getByRole('button', { name: 'Kategorie' }).click();
  await expect(by.getByRole('button', { name: 'Kategorie' })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('heading', { name: /podle kategorií/ })).toBeVisible();
  await by.getByRole('button', { name: 'Souhrn' }).click();
  await expect(main.getByRole('heading', { name: 'Utraceno podle rozpočtů' })).toHaveCount(0);
  await main.getByRole('button', { name: /^Zaměstnavatel s\.r\.o\./ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
});

test('the spending calendar shows a day and moves between months', async ({ page }) => {
  await openDemo(page, '/spending-calendar');
  await expect(title(page, 'Kalendář výdajů')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Průměr na den');
  await expect(main.getByRole('button', { name: 'Následující období' })).toBeDisabled();
  const month = main.getByRole('heading', { level: 2 }).first();
  const current = await month.innerText();

  const spentDay = main.getByRole('button', { name: /, utraceno / }).first();
  const label = (await spentDay.getAttribute('aria-label')) ?? (await spentDay.innerText());
  const dayName = label.split(',')[0];
  await spentDay.click();
  await expect(spentDay).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('heading', { name: dayName, level: 3 })).toBeVisible();
  await expect(main.getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();

  await main.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(month).not.toHaveText(current);
  await expect(main.getByRole('button', { name: 'Následující období' })).toBeEnabled();
});
