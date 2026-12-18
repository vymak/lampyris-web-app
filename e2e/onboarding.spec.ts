/* Onboarding: the connection form, the language switch and starting the demo. */
import { test, expect, title } from './demo';

test('the onboarding shows the connection form and starts the demo', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Lampyris', level: 1 })).toBeVisible();
  await expect(page.getByText('Vaše Firefly III v kapse')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Připojení k serveru' })).toBeVisible();
  await expect(page.getByText(/není spojena s projektem Firefly III/)).toBeVisible();

  // Connect needs an address and a token.
  const connect = page.getByRole('button', { name: 'Připojit', exact: true });
  await expect(connect).toBeDisabled();
  await page.getByLabel('Adresa serveru').fill('firefly.example.com/api/v1/');
  await expect(page.getByText('https://firefly.example.com', { exact: false }).first()).toBeVisible();
  await expect(connect).toBeDisabled();
  await page.getByLabel('Přístupový token').fill('not-a-real-token');
  await expect(connect).toBeEnabled();
  await page.getByLabel('Přístupový token').fill('');
  await expect(connect).toBeDisabled();

  await page.getByRole('button', { name: 'Vyzkoušet demo' }).click();
  await expect(title(page, 'Přehled')).toBeVisible();
  // The choice survives a reload.
  await page.reload();
  await expect(title(page, 'Přehled')).toBeVisible();
});

test('the token help and the custom headers expand', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Jak získat token' }).click();
  await expect(page.getByRole('button', { name: 'Jak získat token' })).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Pokročilé: vlastní hlavičky' }).click();
  await expect(page.getByRole('button', { name: 'Pokročilé: vlastní hlavičky' })).toHaveAttribute('aria-expanded', 'true');
});

test('the language switch reloads the app in English and back', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('radio', { name: 'Čeština' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page.getByText('Your Firefly III in your pocket')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  // The demo data is generated in the UI language.
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(title(page, 'Overview')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Checking account', exact: true })).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('button', { name: /^Language/ }).click();
  await page.getByRole('dialog', { name: 'Language' }).getByRole('radio', { name: 'Čeština', exact: true }).click();
  await expect(title(page, 'Nastavení')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
});

test('a public demo (DEMO_ONLY) keeps the sign-in form visible but disabled', async ({ page }) => {
  await page.route('**/config.json', (route) =>
    route.fulfill({ json: { fixedServer: null, version: 'e2e', demo: true, demoOnly: true, imap: false } }),
  );
  await page.goto('/');
  await expect(page.getByText('Toto je demo')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Jak Lampyris získat' })).toHaveAttribute('href', 'https://www.lampyris.app');

  // The form is there, but nothing in it can be used.
  await expect(page.getByRole('heading', { name: 'Připojení k serveru' })).toBeVisible();
  await expect(page.getByLabel('Adresa serveru')).toBeDisabled();
  await expect(page.getByLabel('Přístupový token')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Připojit', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Jak získat token' })).toBeDisabled();

  // The language switch and the demo still work; the demo button comes first.
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page.getByText('This is a demo')).toBeVisible();
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(title(page, 'Overview')).toBeVisible();
});
