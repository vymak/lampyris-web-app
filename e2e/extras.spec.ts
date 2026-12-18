/*
 * The app's own date picker, the accent colour, and the AI chat side panel that knows the screen beside it (desktop).
 * The Gemini API is faked; nothing is sent to Google.
 */
import { test, expect, openDemo, title } from './demo';
import { presetAi } from './fakeGemini';

test('the date field reads a typed date and picks one from its calendar', async ({ page }, info) => {
  await openDemo(page, '/piggy-banks/new');
  await expect(title(page, 'Nová pokladnička')).toBeVisible();
  const start = page.getByLabel('Začátek spoření', { exact: true });

  // Typed in the UI language's format; shown in it again after leaving the field.
  await start.fill('5. 3. 2026');
  await start.blur();
  await expect(start).toHaveValue(/^5\.\s3\.\s2026$/);
  // Text that is no date is not kept: the field shows the date the form holds and says so.
  await start.fill('31. 2. 2026');
  await start.blur();
  await expect(page.getByText(/„31\. 2\. 2026“ není platné datum, zůstává 5\.\s3\.\s2026\./)).toBeVisible();
  await expect(start).toHaveValue(/^5\.\s3\.\s2026$/);
  // A date without its year is read when the field is left (this year), not while it is typed.
  await start.fill('7. 4.');
  await start.press('Enter');
  await expect(start).toHaveValue(new RegExp(`^7\\.\\s4\\.\\s${new Date().getFullYear()}$`));
  await start.fill('2026-03-05');
  await start.blur();
  await expect(page.getByText(/není platné datum/)).toHaveCount(0);

  // The calendar: opens on the date, arrows move the focus, Enter picks, Esc closes only the calendar.
  await page.getByRole('button', { name: 'Vybrat datum' }).first().click();
  const calendar = page.getByRole('dialog', { name: 'Začátek spoření' });
  await expect(calendar.getByRole('grid')).toBeVisible();
  await expect(calendar.getByRole('button', { name: /(^|\s)5\.\sbřezna\s2026$/ })).toBeFocused();
  await page.screenshot({ path: info.outputPath('date-picker.png') });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(calendar).toBeHidden();
  await expect(start).toHaveValue(/^6\.\s3\.\s2026$/);

  await page.getByRole('button', { name: 'Vybrat datum' }).first().click();
  await expect(calendar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(calendar).toBeHidden();
  await expect(title(page, 'Nová pokladnička')).toBeVisible();
});

test('the accent colour applies at once and is kept', async ({ page }, info) => {
  await openDemo(page, '/settings');
  await page.getByRole('button', { name: /^Barva/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Barva' });
  await expect(dialog.getByRole('radio', { name: 'Lampyris' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('radio', { name: 'Modrá' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'blue');
  await page.screenshot({ path: info.outputPath('accent-blue.png') });
  // The primary colour is the generated blue, also on the dialog's own button.
  const primary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
  expect(primary).toContain('oklch');
  const doneColor = await dialog.getByRole('button', { name: 'Hotovo' }).evaluate((el) => getComputedStyle(el).color);
  expect(doneColor).not.toBe('rgb(0, 212, 178)');
  await dialog.getByRole('button', { name: 'Hotovo' }).click();
  await expect(page.getByRole('button', { name: /^Barva.*Modrá/ })).toBeVisible();
  await page.goto('/');
  await expect(title(page, 'Přehled')).toBeVisible();
  await page.screenshot({ path: info.outputPath('accent-blue-dashboard.png') });
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('lampyris.settings') ?? '{}');
    localStorage.setItem('lampyris.settings', JSON.stringify({ ...s, themeMode: 'light', accentColor: 'rose' }));
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'rose');
  await expect(title(page, 'Přehled')).toBeVisible();
  await page.screenshot({ path: info.outputPath('accent-rose-light-dashboard.png') });
});

test('the sign-in page offers the languages as flags', async ({ page }, info) => {
  await page.goto('/');
  const languages = page.getByRole('radiogroup', { name: 'Jazyk' });
  await expect(languages.getByRole('radio', { name: 'Čeština' })).toHaveAttribute('aria-checked', 'true');
  await expect(languages.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'false');
  await expect(languages.locator('svg')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('sign-in-flags.png') });
});

test('the chat side panel stays open and knows the screen beside it', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'The side panel is a desktop layout');
  await presetAi(page);
  const prompts: string[] = [];
  const systems: string[] = [];
  await page.route(/generativelanguage\.googleapis\.com/, async (route) => {
    const body = route.request().postDataJSON() as { systemInstruction?: { parts: { text: string }[] }; contents: unknown };
    prompts.push(JSON.stringify(body.contents));
    systems.push(body.systemInstruction?.parts[0]?.text ?? '');
    await route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Zůstatek mírně roste.' }] }, finishReason: 'STOP' }] } });
  });

  await openDemo(page, '/accounts');
  await page.getByRole('main').getByRole('button', { name: /^Běžný účet/ }).click();
  await expect(title(page, 'Běžný účet')).toBeVisible();

  await page.getByRole('navigation').getByRole('button', { name: 'Chat s AI' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat s AI' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('K této obrazovce')).toBeVisible();
  await panel.getByRole('button', { name: /zůstatek tohoto účtu/ }).click();
  // The consent names what the panel sends besides the question.
  await expect(page.getByRole('dialog')).toContainText('název obrazovky a otevřeného detailu');
  await page.getByRole('dialog').getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(panel.getByText('Zůstatek mírně roste.')).toBeVisible();
  // What is open goes with the question as the app's note, not into the system instruction.
  expect(prompts.at(-1)).toContain('„Běžný účet“');
  expect(prompts.at(-1)).toContain('Poznámka aplikace');
  expect(systems.at(-1)).not.toContain('Běžný účet');
  await page.screenshot({ path: info.outputPath('chat-panel.png') });

  // It stays beside the next page, with the same conversation.
  await page.getByRole('navigation').getByRole('link', { name: 'Rozpočty' }).click();
  await expect(title(page, 'Rozpočty')).toBeVisible();
  await expect(panel.getByText('Zůstatek mírně roste.')).toBeVisible();

  // Its X closes it, and it stays closed after a reload.
  await panel.getByRole('button', { name: 'Zavřít panel chatu' }).click();
  await expect(panel).toBeHidden();
  await page.reload();
  await expect(title(page, 'Rozpočty')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Chat s AI' })).toHaveCount(0);
});
