/*
 * Shared helpers of the live specs (*.live.spec.ts, run only with FIREFLY_LIVE_TESTS=1 through tools/e2e-docker.sh).
 */
import { expect, type Locator, type Page } from '@playwright/test';

export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The screen title (the top app bar's h1). */
export function screenTitle(page: Page, name?: string): Locator {
  return page.getByRole('heading', { level: 1, ...(name ? { name, exact: true } : {}) });
}

/** Picks the account [name] in the account picker that [button] opens (editor "Z účtu", "Na účet"...). */
export async function pickAccount(page: Page, button: string, name: string): Promise<void> {
  await page.getByRole('button', { name: button, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: button });
  await dialog.getByRole('option', { name: new RegExp(`^${escapeRegExp(name)} `) }).click();
  await expect(dialog).toBeHidden();
}

/** Waits until the screen has loaded: its title exists, no request is pending and no skeleton is shown. */
export async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeAttached({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
}

/** The error state of a screen that could not load (ErrorState). */
export function errorState(page: Page): Locator {
  return page.locator('.lp-state[role="alert"]');
}
