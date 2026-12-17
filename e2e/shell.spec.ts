/*
 * The app shell: bottom navigation bar on phones, navigation rail from 600 px, the labelled side menu from 1100 px
 * (layout.spec.ts covers it), every destination and the 404 page.
 */
import { test, expect, openDemo, title, isMobile, isDesktop } from './demo';

const nav = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: 'Lampyris' }).filter({ visible: true });

test('the top-level destinations are reachable from the navigation', async ({ page }, info) => {
  await openDemo(page);
  const destinations: [string, string][] = [
    ['Transakce', 'Transakce'],
    ['Účty', 'Účty'],
    ['Rozpočty', 'Rozpočty'],
    // The side menu on desktop lists the More page's sections itself instead of "Více".
    ...(isDesktop(info) ? [] : ([['Více', 'Více']] as [string, string][])),
    ['Přehled', 'Přehled'],
  ];
  for (const [link, heading] of destinations) {
    await nav(page).getByRole('link', { name: link, exact: true }).click();
    await expect(title(page, heading)).toBeVisible();
    await expect(nav(page).getByRole('link', { name: link, exact: true })).toHaveAttribute('aria-current', 'page');
  }
});

test('phones get a bottom bar, wider screens a rail with the logo', async ({ page }, info) => {
  await openDemo(page);
  await expect(nav(page)).toHaveCount(1);
  if (isMobile(info)) await expect(nav(page).getByRole('img', { name: 'Lampyris' })).toHaveCount(0);
  else await expect(nav(page).getByRole('img', { name: 'Lampyris' })).toBeVisible();

  await page.setViewportSize({ width: 599, height: 800 });
  await expect(nav(page)).toHaveCount(1);
  await expect(nav(page).getByRole('img', { name: 'Lampyris' })).toHaveCount(0);
  await page.setViewportSize({ width: 600, height: 800 });
  await expect(nav(page)).toHaveCount(1);
  await expect(nav(page).getByRole('img', { name: 'Lampyris' })).toBeVisible();
});

test('the bottom bar hides on detail screens, the rail stays', async ({ page }) => {
  await openDemo(page);
  await page.setViewportSize({ width: 400, height: 800 });
  await nav(page).getByRole('link', { name: 'Více' }).click();
  await page.getByRole('link', { name: /^Nastavení/ }).click();
  await expect(title(page, 'Nastavení')).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(nav(page)).toHaveCount(1);
  // The rail highlights the destination the detail belongs to.
  await expect(nav(page).getByRole('link', { name: 'Více' })).toHaveAttribute('aria-current', 'page');
});

test('every screen of the More page opens', async ({ page }, info) => {
  // On desktop the side menu has the same links (and its screens no back arrow): check the More page at tablet width.
  if (isDesktop(info)) await page.setViewportSize({ width: 1024, height: 900 });
  await openDemo(page, '/more');
  await expect(page.getByRole('button', { name: /^Ukázková data/ })).toBeVisible();
  for (const section of ['Analýza a třídění', 'Plánování', 'Aplikace']) await expect(page.getByRole('heading', { name: section })).toBeVisible();
  const screens: [RegExp, string][] = [
    [/^Statistiky/, 'Statistiky'],
    [/^Peněžní tok/, 'Peněžní tok'],
    [/^Kalendář výdajů/, 'Kalendář výdajů'],
    [/^Kategorie/, 'Kategorie'],
    [/^Štítky/, 'Štítky'],
    [/^Skupiny/, 'Skupiny'],
    [/^Pokladničky/, 'Pokladničky'],
    [/^Pravidelné platby/, 'Pravidelné platby'],
    [/^Šablony/, 'Šablony'],
    [/^Opakované transakce/, 'Opakované transakce'],
    [/^Pravidla/, 'Pravidla'],
    [/^Účtenky/, 'Účtenky'],
    [/^Export transakcí/, 'Export'],
    [/^Nastavení/, 'Nastavení'],
    [/^O aplikaci/, 'O aplikaci'],
  ];
  for (const [link, heading] of screens) {
    await page.getByRole('link', { name: link }).click();
    await expect(title(page, heading)).toBeVisible();
    await page.getByRole('button', { name: 'Zpět' }).click();
    await expect(title(page, 'Více')).toBeVisible();
  }
  // The demo card opens the settings with the connection section.
  await page.getByRole('button', { name: /^Ukázková data/ }).click();
  await expect(title(page, 'Nastavení')).toBeVisible();
});

test('an unknown address shows the 404 page with a way home', async ({ page }) => {
  await openDemo(page, '/tohle-neexistuje');
  await expect(title(page, 'Stránka nenalezena')).toBeVisible();
  await page.getByRole('button', { name: 'Zpět na Přehled' }).click();
  await expect(title(page, 'Přehled')).toBeVisible();
});

test('a detail of a missing record says it was not found', async ({ page }) => {
  await openDemo(page, '/transactions/999999');
  await expect(page.getByRole('heading', { name: 'Transakce neexistuje' })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Zpět' }).click();
  await expect(title(page, 'Transakce')).toBeVisible();
});

test('an id in the address that is a path opens no screen', async ({ page }) => {
  // Decoded, the id would be "../categories/7": the budget screen would show, and delete, a category.
  for (const path of ['/budgets/..%2Fcategories%2F7', '/accounts/7%3Fforce=1', '/transactions/7%2Flinks']) {
    await openDemo(page, path);
    await expect(title(page, 'Stránka nenalezena')).toBeVisible();
  }
});
