/*
 * AI features without a key: rule suggestions, the chat, the key sheet in Settings and the tips. No key is ever
 * entered and nothing is sent to Google.
 */
import { test, expect, openDemo, go, title } from './demo';

test.beforeEach(async ({ page }) => {
  // Safety net: the demo must never call the Gemini API in these tests.
  await page.route(/generativelanguage\.googleapis\.com/, (route) => route.abort());
});

test('rule suggestions explain what is sent and need a key', async ({ page }) => {
  await openDemo(page, '/rules/suggestions');
  await expect(title(page, 'Návrhy pravidel')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Pravidla z transakcí bez kategorie' })).toBeVisible();
  await expect(main).toContainText('Co se odešle do Googlu');
  const periods = main.getByRole('group', { name: 'Projít transakce za posledních' });
  await expect(periods.getByRole('button', { name: '90 dní' })).toHaveAttribute('aria-pressed', 'true');
  await periods.getByRole('button', { name: '30 dní' }).click();
  await expect(periods.getByRole('button', { name: '30 dní' })).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByRole('button', { name: 'Navrhnout pravidla' })).toBeDisabled();
});

test('the chat asks for a key and leads to Settings', async ({ page }) => {
  await openDemo(page, '/chat');
  await expect(title(page, 'Chat s AI')).toBeVisible();
  await expect(page.getByText('Chat potřebuje klíč Google AI Studio a vybraný model. Nastavíte je v Nastavení.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Nastavení' }).click();
  await expect(title(page, 'Nastavení')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Umělá inteligence' })).toBeVisible();
});

test('the key sheet checks the key locally before anything is sent', async ({ page }) => {
  await openDemo(page, '/settings');
  await expect(page.getByRole('link', { name: 'Otevřít Google AI Studio v prohlížeči' })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');
  await page.getByRole('button', { name: /^Přidat klíč Google AI Studio/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Klíč Google AI Studio' })).toBeVisible();
  await expect(sheet).toContainText('Krok 1 ze 2: vložte a ověřte klíč');
  await expect(sheet.getByLabel('API klíč')).toHaveValue('');
  // Checked locally first: an empty key or one with foreign characters never leaves the browser.
  await sheet.getByRole('button', { name: 'Ověřit klíč' }).click();
  await expect(sheet).toContainText('Vložte API klíč.');
  await sheet.getByLabel('API klíč').fill('neplatný-klíč');
  await sheet.getByRole('button', { name: 'Ověřit klíč' }).click();
  await expect(sheet).toContainText('Klíč obsahuje nepovolené znaky.');
  await sheet.getByRole('button', { name: 'Zrušit' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: /^Přidat klíč Google AI Studio/ })).toBeVisible();
});

test('the rules tip can be dismissed', async ({ page }) => {
  await openDemo(page, '/rules');
  const rulesTip = page.getByText(/Pravidla vám může navrhnout AI/);
  await expect(rulesTip).toBeVisible();
  await page.getByRole('button', { name: 'Skrýt tip' }).click();
  await expect(rulesTip).toBeHidden();
});

test('the AI tips can be dismissed', async ({ page }) => {
  await openDemo(page, '/transactions/new');
  const editorTip = page.getByText('Účtenky může číst AI – nastavte klíč v Nastavení.');
  await expect(editorTip).toBeVisible();
  await page.getByRole('button', { name: 'Skrýt tip' }).click();
  await expect(editorTip).toBeHidden();

  // One "Skrýt tip" hides the rules tip too.
  await go(page, '/rules');
  await expect(title(page, 'Pravidla')).toBeVisible();
  await expect(page.getByText(/Pravidla vám může navrhnout AI/)).toBeHidden();

  // Dismissed tips stay hidden after a reload.
  await page.goto('/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  await expect(editorTip).toBeHidden();
});
