/* Settings (theme, language, default account, sign out) and About. */
import { test, expect, openDemo, go, title } from './demo';

test('the settings list every section', async ({ page }) => {
  await openDemo(page, '/settings');
  await expect(title(page, 'Nastavení')).toBeVisible();
  for (const section of ['Vzhled', 'Soukromí', 'Transakce', 'Umělá inteligence', 'Připojení', 'O aplikaci']) {
    await expect(page.getByRole('heading', { name: section, level: 2 })).toBeVisible();
  }
  await expect(page.getByRole('main')).toContainText('Režim demo');
  await expect(page.getByRole('main')).toContainText(/Verze aplikace\s*Lampyris \d+\.\d+\.\d+/);
});

test('the theme switches to light and back and survives a reload', async ({ page }) => {
  await openDemo(page, '/settings');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: /^Motiv/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Motiv' });
  await expect(dialog.getByRole('radio', { name: 'Tmavý (výchozí)' })).toBeChecked();
  await dialog.getByRole('radio', { name: 'Světlý' }).click();
  await expect(dialog).toBeHidden();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('button', { name: /^Motiv/ })).toContainText('Světlý');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');

  await page.getByRole('button', { name: /^Motiv/ }).click();
  await page.getByRole('dialog', { name: 'Motiv' }).getByRole('radio', { name: 'Podle systému' }).click();
  await expect(page.getByRole('button', { name: /^Motiv/ })).toContainText('Podle systému');
  await page.getByRole('button', { name: /^Motiv/ }).click();
  await page.getByRole('dialog', { name: 'Motiv' }).getByRole('radio', { name: 'Tmavý (výchozí)' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
});

test('the language switches to English and back', async ({ page }) => {
  await openDemo(page, '/settings');
  await page.getByRole('button', { name: /^Jazyk/ }).click();
  await page.getByRole('dialog', { name: 'Jazyk' }).getByRole('radio', { name: 'English' }).click();
  await expect(title(page, 'Settings')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible();
  await page.getByRole('button', { name: /^Language/ }).click();
  await page.getByRole('dialog', { name: 'Language' }).getByRole('radio', { name: /^Browser language/ }).click();
  await expect(title(page, 'Nastavení')).toBeVisible();
});

test('the default account preselects the source of a new withdrawal', async ({ page }) => {
  await openDemo(page, '/settings');
  await page.getByRole('button', { name: /^Výchozí účet/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Výchozí účet' });
  await expect(dialog.getByRole('radio', { name: 'Žádný' })).toBeChecked();
  await dialog.getByRole('radio', { name: /^Hotovost/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: /^Výchozí účet/ })).toContainText('Hotovost');

  await go(page, '/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Z účtu, Hotovost' })).toBeVisible();
});

test('leaving the demo returns to onboarding', async ({ page }) => {
  await openDemo(page, '/settings');
  await page.getByRole('button', { name: 'Připojit vlastní server' }).click();
  await expect(page.getByRole('heading', { name: 'Připojení k serveru' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vyzkoušet demo' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Vyzkoušet demo' })).toBeVisible();
});

test('About shows the version, the disclaimer and the links', async ({ page }) => {
  await openDemo(page, '/about');
  await expect(title(page, 'O aplikaci')).toBeVisible();
  const main = page.getByRole('main');
  for (const heading of ['Lampyris', 'Neoficiální klient', 'Autor', 'Soukromí', 'Open-source knihovny']) await expect(main.getByRole('heading', { name: heading })).toBeVisible();
  await expect(main).toContainText(/Verze \d+\.\d+\.\d+/);
  await expect(main).toContainText('Lampyris není spojena s projektem Firefly III ani s jeho autorem.');
  await expect(main.getByRole('link', { name: 'Otevřít zásady ochrany soukromí' })).toHaveAttribute('href', 'https://www.lampyris.app/privacy');
  await expect(main.getByRole('link', { name: /^www\.firefly-iii\.org/ })).toHaveAttribute('href', 'https://www.firefly-iii.org');
  await expect(main.getByRole('link', { name: /^www\.lampyris\.app/ })).toHaveAttribute('href', 'https://www.lampyris.app/');
  await expect(main).toContainText('React Router');
});
