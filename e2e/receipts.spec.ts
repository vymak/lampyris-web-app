/*
 * Receipts on the web: drag and drop and paste (Ctrl+V) in the transaction editor and the transaction detail, and the
 * batch screen /receipts (AI reading, duplicates, editing a row, saving with the receipt attached, files shared to the
 * installed app). The Gemini API is never called: every request to it is answered here with a Gemini-shaped JSON
 * like the fixtures in src/data/ai/__fixtures__, and the AI "key" is a placeholder stored unencrypted.
 */
import type { Page, Route } from '@playwright/test';
import { test, expect, openDemo, go, title, snackbar, createWithdrawal, tinyPng } from './demo';

const PNG_BASE64 = tinyPng().buffer.toString('base64');

/** Today and [days] before in Prague (the browser's zone), as yyyy-mm-dd. */
function pragueDate(daysBack = 0): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(Date.now() - daysBack * 86_400_000));
}

interface FakeReceipt {
  merchant: string;
  total: number;
  description: string;
  category: string | null;
  daysBack?: number;
}

/** A Gemini generateContent answer with [r] as the receipt JSON (shape of gemini_receipt_ok.json). */
function geminiAnswer(r: FakeReceipt) {
  const receipt = {
    is_receipt: true,
    merchant: r.merchant,
    date: pragueDate(r.daysBack ?? 0),
    total: r.total,
    currency: 'CZK',
    items: [{ name: r.description, quantity: 1, amount: r.total }],
    description: r.description,
    category: r.category,
    confidence: 0.95,
  };
  return {
    candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(receipt) }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100, totalTokenCount: 1100 },
    modelVersion: 'gemini-3.5-flash',
  };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-goog-api-key',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
};

/** Answers the Gemini API with [receipts] in turn (the last one again when they run out); returns the request count. */
async function fakeGemini(page: Page, receipts: FakeReceipt[]): Promise<{ count: () => number }> {
  let requests = 0;
  await page.route(/generativelanguage\.googleapis\.com/, async (route: Route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const receipt = receipts[Math.min(requests, receipts.length - 1)];
    requests++;
    await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(geminiAnswer(receipt)) });
  });
  return { count: () => requests };
}

/** A key and a model as if set in Settings (the receipt consent not given yet). */
async function aiReady(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (localStorage.getItem('lampyris.ai')) return;
    const plain = JSON.stringify({ plain: btoa('AIzaSy-e2e-placeholder-key-not-real-000') });
    localStorage.setItem('lampyris.ai', JSON.stringify({ encryptedKey: plain, modelId: 'gemini-3.5-flash', modelDisplayName: 'Gemini 3.5 Flash' }));
  });
}

/** A DataTransfer in the page holding PNGs named [names]. */
async function pngTransfer(page: Page, names: string[]) {
  return page.evaluateHandle(
    ({ base64, names }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      for (const name of names) dt.items.add(new File([bytes], name, { type: 'image/png' }));
      return dt;
    },
    { base64: PNG_BASE64, names },
  );
}

/** Drags PNGs over [selector] (the overlay shows) and drops them. */
async function dropPngs(page: Page, selector: string, names: string[]): Promise<void> {
  const dt = await pngTransfer(page, names);
  const target = page.locator(selector).first();
  await target.dispatchEvent('dragenter', { dataTransfer: dt });
  await target.dispatchEvent('dragover', { dataTransfer: dt });
  await expect(page.getByTestId('drop-overlay')).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer: dt });
  await expect(page.getByTestId('drop-overlay')).toHaveCount(0);
}

/** Pastes a PNG (and optionally text) as Ctrl+V does, aimed at [selector] (default: the page body). */
async function pastePng(page: Page, options: { name?: string; text?: string; selector?: string } = {}): Promise<void> {
  await page.evaluate(
    ({ base64, name, text, selector }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      if (text) dt.setData('text/plain', text);
      dt.items.add(new File([bytes], name, { type: 'image/png' }));
      const target = selector ? document.querySelector(selector) : document.body;
      target?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    { base64: PNG_BASE64, name: options.name ?? 'image.png', text: options.text ?? '', selector: options.selector ?? '' },
  );
}

test('a receipt dropped on the editor is attached and can be read right away', async ({ page }) => {
  await aiReady(page);
  const gemini = await fakeGemini(page, [{ merchant: 'Pekárna U Mlýna', total: 137.4, description: 'Chléb a rohlíky', category: 'Potraviny' }]);
  await openDemo(page, '/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();

  await dropPngs(page, '.ed-form', ['uctenka-drop.png']);
  await expect(page.getByText('uctenka-drop.png', { exact: true })).toBeVisible();
  await expect(snackbar(page).filter({ hasText: 'Přidána příloha uctenka-drop.png' })).toBeVisible();
  expect(gemini.count()).toBe(0);

  // "Vytěžit" in the snackbar: the receipt consent first, then the AI fills the form.
  await page.getByRole('button', { name: 'Vytěžit', exact: true }).click();
  const consent = page.getByRole('dialog', { name: 'Odesílat účtenky do Googlu?' });
  await consent.getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  await expect(page.getByText('Vyplněno z účtenky')).toBeVisible();
  await expect(page.getByLabel('Částka', { exact: true })).toHaveValue('137,40');
  await expect(page.getByRole('combobox', { name: 'Komu' })).toHaveValue('Pekárna U Mlýna');
  expect(gemini.count()).toBe(1);
  // The dropped file stays a normal attachment (it is uploaded with the transaction).
  await expect(page.getByText('uctenka-drop.png', { exact: true })).toBeVisible();
});

test('an image pasted into the editor is attached, a text paste into a field is not', async ({ page }) => {
  await openDemo(page, '/transactions/new');
  await expect(title(page, 'Nový výdaj')).toBeVisible();
  // Without the AI the snackbar offers nothing to read.
  await pastePng(page);
  await expect(page.getByText(/^obrazek-\d{8}-\d{6}\.png$/)).toBeVisible();
  await expect(snackbar(page).filter({ hasText: /Přidána příloha obrazek-/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vytěžit', exact: true })).toHaveCount(0);

  // Text and an image on the clipboard while typing in a field: that is a text paste.
  const description = page.getByRole('combobox', { name: 'Popis' });
  await description.focus();
  await pastePng(page, { name: 'z-tabulky.png', text: 'Nákup', selector: 'input:focus' });
  await expect(page.getByText('z-tabulky.png')).toHaveCount(0);
});

test('files dropped or pasted on the transaction detail are uploaded', async ({ page }) => {
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '42', description: 'E2E přetažení' });
  await dropPngs(page, 'main', ['uctenka-detail.png']);
  await expect(page.getByRole('button', { name: 'uctenka-detail.png, Otevřít přílohu' })).toBeVisible();
  await pastePng(page, { name: 'vlozena.png' });
  await expect(page.getByRole('button', { name: 'vlozena.png, Otevřít přílohu' })).toBeVisible();
});

test('a batch of receipts is read, edited and saved; the receipt of a stored payment is attached to it', async ({ page }) => {
  await aiReady(page);
  const gemini = await fakeGemini(page, [
    { merchant: 'Lékárna Na Rohu', total: 263.9, description: 'Léky', category: 'Zdraví', daysBack: 1 },
    { merchant: 'Kavárna Kotva', total: 345, description: 'Káva a dort', category: 'Restaurace a kavárny' },
    { merchant: 'Pekárna U Mlýna', total: 137.4, description: 'Chléb a rohlíky', category: 'Potraviny' },
  ]);
  await openDemo(page, '/transactions');
  // The stored twin of one receipt.
  await createWithdrawal(page, { amount: '345', description: 'E2E káva', counterparty: 'Kavárna Kotva' });

  await go(page, '/receipts');
  await expect(title(page, 'Účtenky')).toBeVisible();
  await page.getByLabel('Soubory účtenek').setInputFiles([tinyPng('uctenka-1.png'), tinyPng('uctenka-2.png'), tinyPng('uctenka-3.png')]);
  await page.getByRole('dialog', { name: 'Odesílat účtenky do Googlu?' }).getByRole('button', { name: 'Rozumím a souhlasím' }).click();

  const rows = page.locator('li.rc-row');
  await expect(rows).toHaveCount(3);
  const pharmacy = rows.filter({ hasText: 'Lékárna Na Rohu' });
  const cafe = rows.filter({ hasText: 'Kavárna Kotva' });
  const bakery = rows.filter({ hasText: 'Pekárna U Mlýna' });
  await expect(pharmacy).toContainText('Připraveno');
  await expect(bakery).toContainText('Připraveno');
  await expect(cafe).toContainText('Přiloží se k existující transakci');
  await expect(cafe).toContainText('Existující transakce: E2E káva');
  expect(gemini.count()).toBe(3);
  await expect(cafe.getByRole('checkbox')).toBeChecked();
  // The user may want a new one, and change their mind.
  await cafe.getByRole('button', { name: 'Vytvořit novou' }).click();
  await expect(cafe).toContainText('Možná už je uložená');
  await cafe.getByRole('button', { name: 'Přiložit k existující' }).click();
  await expect(cafe).toContainText('Přiloží se k existující transakci');
  await expect(pharmacy.getByRole('checkbox')).toBeChecked();
  await expect(pharmacy).toContainText('-263,90 Kč');

  // Edit a row in the dialog.
  await pharmacy.getByRole('button', { name: /^Upravit účtenku/ }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Upravit účtenku' });
  await expect(dialog.getByLabel('Popis', { exact: true })).toHaveValue('Léky');
  await dialog.getByLabel('Popis', { exact: true }).fill('E2E léky z účtenky');
  await dialog.getByRole('button', { name: 'Použít' }).click();
  await expect(dialog).toBeHidden();
  await expect(rows.filter({ hasText: 'E2E léky z účtenky' })).toHaveCount(1);

  await page.screenshot({ path: `test-results/receipts-${test.info().project.name}.png`, fullPage: true });
  // Two new transactions, one receipt for the stored one.
  await page.getByRole('button', { name: 'Uložit vybrané (3)' }).click();
  const confirm = page.getByRole('dialog', { name: 'Uložit transakce?' });
  await expect(confirm).toContainText('K existujícím transakcím se přiloží účtenky (1)');
  await expect(confirm).toContainText('Vytvoří se nové výdaje (2)');
  await confirm.getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByText('Uloženo: 2. Přiloženo k existujícím: 1.')).toBeVisible();
  const saved = rows.filter({ hasText: 'E2E léky z účtenky' });
  await expect(saved.getByText('Uloženo', { exact: true })).toBeVisible();
  await expect(bakery.getByText('Uloženo', { exact: true })).toBeVisible();
  await expect(cafe.getByText('Přiloženo', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Uložit vybrané (0)' })).toBeDisabled();

  // The stored payment: no twin, its receipt attached, the empty category filled in, its own description kept.
  await cafe.getByRole('link', { name: 'Otevřít transakci' }).click();
  await expect(page.getByRole('heading', { name: 'E2E káva', level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: /^uctenka-\d{8}\.jpg, Otevřít přílohu$/ })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Restaurace a kavárny');
  await go(page, '/transactions');
  await expect(page.getByText('E2E káva')).toHaveCount(1);
  await expect(page.getByText('Káva a dort')).toHaveCount(0);

  // A new transaction has its receipt too.
  await page.getByText('E2E léky z účtenky').first().click();
  await expect(page.getByRole('heading', { name: 'E2E léky z účtenky', level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: /^uctenka-\d{8}\.jpg, Otevřít přílohu$/ })).toBeVisible();
});

test('a payment of another counterparty is only offered: nothing is selected until the user decides', async ({ page }) => {
  await aiReady(page);
  await fakeGemini(page, [{ merchant: 'Bistro Rohlík', total: 294, description: 'Oběd' }]);
  await openDemo(page, '/transactions');
  await createWithdrawal(page, { amount: '294', description: 'E2E platba kartou', counterparty: 'GASTRO PROVOZ 123' });
  await go(page, '/receipts');
  await page.getByLabel('Soubory účtenek').setInputFiles([tinyPng('uctenka-9.png')]);
  await page.getByRole('dialog', { name: 'Odesílat účtenky do Googlu?' }).getByRole('button', { name: 'Rozumím a souhlasím' }).click();
  const row = page.locator('li.rc-row');
  await expect(row).toContainText('Možná shoda, zkontrolujte ji');
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Uložit vybrané (0)' })).toBeDisabled();
  // Either choice selects the row.
  await row.getByRole('button', { name: 'Vytvořit novou' }).click();
  await expect(page.getByRole('button', { name: 'Uložit vybrané (1)' })).toBeEnabled();
  await row.getByRole('button', { name: 'Přiložit k existující' }).click();
  await page.getByRole('button', { name: 'Uložit vybrané (1)' }).click();
  await page.getByRole('dialog', { name: 'Přiložit účtenky?' }).getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByText('Přiloženo k existujícím: 1.', { exact: true })).toBeVisible();
});

test('files shared to the installed app wait for the receipts screen; without the AI the rows are filled by hand', async ({ page }) => {
  await page.route(/generativelanguage\.googleapis\.com/, (route) => route.abort());
  await openDemo(page, '/');
  // The records public/sw.js writes for two shares (files with a text, a text alone), as putSharedItems does.
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const at = Date.now();
    const text = (value: string, when: number) => ({ name: 'shared.txt', type: 'text/plain', blob: new Blob([value], { type: 'text/plain' }), at: when, text: value });
    const items = [
      { name: 'sdilena-1.png', type: 'image/png', blob: new Blob([bytes], { type: 'image/png' }), at },
      { name: 'sdilena-2.png', type: 'image/png', blob: new Blob([bytes, bytes], { type: 'image/png' }), at },
      text('Nákup na trhu', at),
      text('https://example.com/objednavka/42', at + 1),
    ];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('lampyris-share', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('files')) req.result.createObjectStore('files', { autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      for (const item of items) tx.objectStore('files').add(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, PNG_BASE64);

  await go(page, '/receipts?shared=1');
  await expect(title(page, 'Účtenky')).toBeVisible();
  await expect(page).toHaveURL(/\/receipts$/);
  const rows = page.locator('li.rc-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Vyplňte ručně');
  await expect(page.getByText('AI není nastavená')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sdílený text' })).toBeVisible();
  await expect(page.getByText('https://example.com/objednavka/42')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Uložit vybrané (0)' })).toBeDisabled();

  // Fill one row by hand: it becomes ready and selected.
  await rows.first().getByRole('button', { name: /^Upravit účtenku/ }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Upravit účtenku' });
  await expect(dialog.getByLabel('Poznámky')).toHaveValue('Nákup na trhu');
  await dialog.getByLabel(/^Částka v CZK/).fill('58');
  await dialog.getByRole('combobox', { name: 'Komu' }).fill('Trh na náměstí');
  await dialog.getByRole('button', { name: 'Použít' }).click();
  await expect(rows.first()).toContainText('Připraveno');
  await page.getByRole('button', { name: 'Uložit vybrané (1)' }).click();
  await page.getByRole('dialog', { name: 'Uložit transakce?' }).getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByText('Uloženo: 1.')).toBeVisible();

  // The inbox is empty now: opening the shared link again finds nothing.
  await go(page, '/');
  await go(page, '/receipts?shared=1');
  await expect(snackbar(page).filter({ hasText: 'Ze sdílení nic nečeká.' })).toBeVisible();
});
