import { expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIVE = process.env.FIREFLY_LIVE_TESTS === '1';

/** Test user credentials from test-server.env (never printed). */
export function liveEnv(): { url: string; token: string } {
  const files = [process.env.FIREFLY_TEST_ENV, join(process.cwd(), 'test-server.env'), '/mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env'].filter((p): p is string => !!p);
  const vars: Record<string, string> = {};
  const file = files.find((f) => existsSync(f));
  if (file) for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const url = process.env.FIREFLY_TEST_URL ?? vars.FIREFLY_TEST_URL;
  const token = process.env.FIREFLY_TEST_TOKEN ?? vars.FIREFLY_TEST_TOKEN;
  if (!url || !token) throw new Error('test-server.env missing');
  return { url, token };
}

/** Collects console errors and failed app requests; call check() at the end of a test. */
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  return { errors, check: () => expect(errors, errors.join('\n')).toEqual([]) };
}

export async function startDemo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Vyzkoušet demo' }).click();
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible();
}

export async function connectLive(page: Page) {
  const { url, token } = liveEnv();
  await page.goto('/');
  await page.getByLabel('Adresa serveru').fill(url);
  await page.getByLabel('Přístupový token').fill(token);
  await page.getByRole('button', { name: 'Připojit' }).click();
  await expect(page.getByRole('heading', { name: 'Přehled' })).toBeVisible({ timeout: 30_000 });
}
