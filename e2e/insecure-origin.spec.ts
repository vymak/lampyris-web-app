/*
 * The app opened over plain http on a LAN address (as on TrueNAS: http://192.168.0.107:30106) is not a secure context,
 * so the browser offers no WebCrypto. The token must still be saved (unencrypted, with a warning). Regression: the
 * onboarding failed with "Cannot read properties of undefined (reading 'generateKey')".
 */
import { test, expect } from '@playwright/test';
import { networkInterfaces } from 'node:os';


function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

const host = lanAddress();
const base = host ? `http://${host}:8095` : null;

test.skip(!base, 'no non-loopback address in this environment');

test('a non-secure origin shows the unencrypted-storage warning', async ({ page }) => {
  await page.goto(`${base}/`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await expect(page.getByText('Bez HTTPS se token uloží nešifrovaně')).toBeVisible();
  await expect(page.getByText('Uloží se jen v tomto prohlížeči, bez HTTPS nešifrovaně.')).toBeVisible();
  // Demo works without WebCrypto too.
  await page.getByRole('button', { name: 'Vyzkoušet demo' }).click();
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible();
});

test('a token is saved and reused on a non-secure origin', async ({ page }) => {
  // A fake server answers the connection check, so no real token is needed (and none lands in failure snapshots).
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/proxy/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/proxy/api/v1/', '');
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === 'about/user') return json(200, { data: { type: 'users', id: '1', attributes: { email: 'test@example.invalid', role: null } } });
    if (path === 'about') return json(200, { data: { version: '6.7.18', api_version: '6.7.18' } });
    if (path === 'currencies/primary') return json(200, { data: { id: '1', attributes: { code: 'CZK', symbol: 'Kč', decimal_places: 2, name: 'Czech koruna' } } });
    return json(404, { message: 'not found' });
  });
  await page.goto(`${base}/`);
  await page.getByLabel('Adresa serveru').fill('http://firefly.invalid:8080');
  await page.getByLabel('Přístupový token').fill('fake-token-for-tests');
  const connect = page.getByRole('button', { name: 'Připojit', exact: true });
  // http:// to an address outside a local network asks once more; cancelling connects to nothing.
  const question = page.getByRole('dialog', { name: 'Připojit bez šifrování?' });
  await connect.click();
  await question.getByRole('button', { name: 'Zrušit' }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Připojení k serveru' })).toBeVisible();
  await connect.click();
  await question.getByRole('button', { name: 'Přesto připojit' }).click();
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible({ timeout: 30_000 });
  // After a reload the stored (unencrypted) token still works: no return to the onboarding.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible({ timeout: 30_000 });
  const stored = await page.evaluate(() => localStorage.getItem('lampyris.secret'));
  expect(stored).toContain('"plain"');
  expect(errors).toEqual([]);
});
