/* A stand-in for the Gemini API in the browser tests: the real one is never called. */
import type { Page } from '@playwright/test';

/** A stored key and model (the key in the app's unencrypted format). */
export async function presetAi(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem('lampyris.ai')) return;
    const encryptedKey = JSON.stringify({ plain: btoa('e2e-gemini-key') });
    localStorage.setItem('lampyris.ai', JSON.stringify({ encryptedKey, modelId: 'gemini-3.5-flash', modelDisplayName: 'Gemini 3.5 Flash' }));
  });
}

/** Answers every category request with the first budget and [category] for each sent row; returns the sent texts. */
export async function fakeCategories(page: Page, category: string): Promise<string[]> {
  const sent: string[] = [];
  await page.route(/generativelanguage\.googleapis\.com/, async (route) => {
    const body = route.request().postDataJSON() as any;
    const text: string = body.contents[0].parts[0].text;
    sent.push(text);
    const budgets: string[] = body.generationConfig.responseJsonSchema.properties.transactions.items.properties.budget.enum;
    const transactions = [...text.matchAll(/"id":(\d+)/g)].map((m) => ({ id: Number(m[1]), category, budget: budgets[0] }));
    await route.fulfill({ json: { candidates: [{ content: { parts: [{ text: JSON.stringify({ transactions }) }] }, finishReason: 'STOP' }] } });
  });
  return sent;
}
