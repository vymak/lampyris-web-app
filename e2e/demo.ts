/*
 * Shared setup of the Demo mode specs (*.spec.ts). Every test gets the `errorWatch` fixture automatically, so a
 * console error or an uncaught exception fails it. The demo data lives in memory: a page.goto() reloads the app and
 * generates the data again, so a test that checks a write navigates inside the app with go() (or by clicking).
 * The data is deterministic relative to today, so tests compare amounts before and after a change rather than
 * hard-coding balances that move with the date.
 */
import { test as base, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { watchErrors } from './helpers';

export { expect };

export const test = base.extend<{ errorWatch: ReturnType<typeof watchErrors> }>({
  errorWatch: [
    async ({ page }, use) => {
      const watch = watchErrors(page);
      await use(watch);
      watch.check();
    },
    { auto: true },
  ],
});

/** Opens [path] in Demo mode without going through onboarding (the onboarding spec covers that). */
export async function openDemo(page: Page, path = '/'): Promise<void> {
  await page.addInitScript(() => {
    if (!localStorage.getItem('lampyris.settings')) localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'demo' }));
  });
  await page.goto(path);
  // Detail screens keep their h1 for screen readers only, so wait for it to exist rather than to be visible.
  await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
}

/** Navigates inside the app (no reload), so changes made in this test stay. */
export async function go(page: Page, path: string): Promise<void> {
  await page.evaluate((url) => {
    // The same entry shape react-router pushes, so screens that look at history.state.idx ("is there a page to go
    // back to?") behave as after a click.
    const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

/** The screen title (the top app bar's h1). */
export function title(page: Page, name?: string | RegExp): Locator {
  return page.getByRole('heading', { level: 1, ...(name ? { name, exact: typeof name === 'string' } : {}) });
}

export function isMobile(info: TestInfo): boolean {
  return info.project.name === 'mobile';
}

/**
 * The top app bar of the screen in front: on desktop a detail opens beside its list, whose own top bar comes first
 * in the page, so the last one is the detail's (or the editor's); elsewhere there is only one.
 */
export function topBar(page: Page): Locator {
  return page.getByRole('banner').last();
}

/**
 * The content of a list screen named [name]: on desktop beside an open detail or editor it is a region named by the
 * list's title (the pane holds the page's main), otherwise the page's main. The list comes first in the page.
 */
export function listOf(page: Page, name: string): Locator {
  return page.getByRole('region', { name, exact: true }).or(page.getByRole('main')).first();
}

/** Desktop width (≥ 1100 px): side menu, list and detail side by side, the editor as a panel. */
export function isDesktop(info: TestInfo): boolean {
  return info.project.name === 'desktop';
}

/** The snackbar message. */
export function snackbar(page: Page): Locator {
  return page.getByRole('status');
}

/** A transaction row ("<title>, Otevřít detail"). */
export function txRow(scope: Page | Locator, name: string): Locator {
  return scope.getByRole('button', { name: `${name}, Otevřít detail`, exact: true });
}

/** Any transaction row. */
export function anyTxRow(scope: Page | Locator): Locator {
  return scope.getByRole('button', { name: /, Otevřít detail$/ });
}

const AMOUNT = /([-+−]?\d{1,3}(?:\s\d{3})*,\d{2})\s*Kč/g;

/** The last CZK amount in [text] ("Běžný účet CZ11 … 4567 59 119,20 Kč" → 59119.2). */
export function lastCzk(text: string): number {
  const all = [...text.matchAll(AMOUNT)];
  if (all.length === 0) throw new Error(`no CZK amount in "${text}"`);
  return Number(all[all.length - 1][1].replace(/\s/g, '').replace('−', '-').replace(',', '.'));
}

/** The last CZK amount shown in [locator]. */
export async function czkIn(locator: Locator): Promise<number> {
  return lastCzk(await locator.innerText());
}

/** Balance of an asset account on the Accounts screen (Assets tab). */
export async function accountBalance(page: Page, name: string): Promise<number> {
  await go(page, '/accounts');
  const row = page.getByRole('main').getByRole('button', { name: new RegExp(`^${name} `) }).first();
  await expect(row).toBeVisible();
  return czkIn(row);
}

/** Picks [option] in the account picker that [button] opens (editor "Z účtu", "Na účet"...). */
export async function pickAccount(page: Page, button: string, option: string): Promise<void> {
  await page.getByRole('button', { name: button, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: button });
  await dialog.getByRole('option', { name: new RegExp(`^${option} `) }).click();
  await expect(dialog).toBeHidden();
}

/** A tiny valid PNG (1 × 1 px) as an upload payload. */
export function tinyPng(name = 'uctenka.png') {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}

/** Fills a field of a combobox (autocomplete) and leaves it, so its suggestions close. */
export async function fillCombo(page: Page, name: string, value: string, scope: Page | Locator = page): Promise<void> {
  const field = scope.getByRole('combobox', { name, exact: true });
  await field.fill(value);
  await field.press('Tab');
}

/**
 * Creates a withdrawal through the editor and waits for its detail. Returns to nothing in particular: the caller is
 * on the new transaction's detail.
 */
export async function createWithdrawal(page: Page, o: { amount: string; description: string; account?: string; counterparty?: string }): Promise<void> {
  await go(page, '/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  await page.getByLabel('Částka', { exact: true }).fill(o.amount);
  await fillCombo(page, 'Popis', o.description);
  await pickAccount(page, 'Z účtu', o.account ?? 'Běžný účet');
  await fillCombo(page, 'Komu', o.counterparty ?? 'Kavárna Kotva');
  await page.getByRole('banner').getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByRole('heading', { name: o.description, level: 2 })).toBeVisible();
}
