/*
 * Request bodies for generateContent: the smoke test and the receipt scan (Android: GeminiRequests.kt;
 * docs/AI_ATTACHMENTS_NOTES.md, Gemini §4–§6). camelCase field names only; exactly the documented fields are sent
 * (the ProtoJSON parser rejects unknown request fields with 400). Prompts are in the UI language.
 */
import type { JsonObject } from '@/domain/ai';
import { RECEIPT_JPEG } from '@/domain/ai';
import type { LocalDate } from '@/lib/dates';
import { pick } from '@/i18n/i18n';
import { ReceiptCategories } from './nameChoices';

const THINKING_LOW = 'LOW';
const GENERATION = /^gemini-(\d+)/i;

/** Its answer does not matter; in the UI language like every prompt. */
export const smokeTestPrompt = () => pick('Odpověz pouze: OK', 'Reply only: OK');

/**
 * Tiny text-only request that proves the key may run inference on the model (models.list only proves that the key
 * exists). No schema, no sampling or thinking parameters; not stored in AI Studio logs.
 */
export function smokeTestRequest(): JsonObject {
  return { contents: [{ role: 'user', parts: [{ text: smokeTestPrompt() }] }], store: false };
}

/**
 * thinkingLevel for a request to [modelId] (docs/AI_ATTACHMENTS_NOTES.md §4.1), or null to omit thinkingConfig. LOW
 * for gemini-4* and the non-Lite gemini-3* models (their defaults are slow and bill thousands of thinking tokens).
 * Omitted for Flash-Lite, for gemini-2.5* and older (they reject thinkingLevel with 400) and for unknown ids.
 */
export function receiptThinkingLevel(modelId: string): string | null {
  const match = GENERATION.exec(modelId);
  if (!match) return null;
  const generation = Number(match[1]);
  if (generation < 3 || generation > 4) return null;
  if (modelId.toLowerCase().includes('flash-lite')) return null;
  return THINKING_LOW;
}

const nullableType = (type: string) => [type, 'null'];

/**
 * Receipt OCR with structured output: the document part first, then the text, JSON via responseMimeType +
 * responseJsonSchema. Deliberately NOT sent: temperature/topP/topK/candidateCount, maxOutputTokens, safetySettings and
 * mediaResolution. thinkingConfig only when [thinkingLevel] is set. store: false keeps receipts out of AI Studio logs.
 */
export function receiptRequest(
  base64: string,
  categories: ReceiptCategories,
  currency: string | null,
  today: LocalDate,
  thinkingLevel: string | null = null,
  mimeType: string = RECEIPT_JPEG,
): JsonObject {
  const generationConfig: JsonObject = { responseMimeType: 'application/json', responseJsonSchema: receiptSchema(categories) };
  if (thinkingLevel !== null) generationConfig.thinkingConfig = { thinkingLevel };
  return {
    systemInstruction: { parts: [{ text: receiptSystemPrompt(categories, mimeType !== RECEIPT_JPEG) }] },
    contents: [
      {
        role: 'user',
        parts: [{ inlineData: { mimeType, data: base64 } }, { text: receiptUserPrompt(categories, currency, today) }],
      },
    ],
    generationConfig,
    store: false,
  };
}

/**
 * The rules for the model in the UI language; the description the user sees comes back in that language, while the
 * receipt itself may be in any language. A [document] (a PDF rather than a photo) may be an invoice as well.
 */
export function receiptSystemPrompt(categories: ReceiptCategories, document = false): string {
  const none = ReceiptCategories.NO_CATEGORY;
  const rules: string[] = [];
  if (document) {
    rules.push(
      pick(
        'Dokument může být účtenka, faktura nebo potvrzení o platbě. U faktury je total částka k úhradě, ' +
          'date datum vystavení (ne splatnosti) a merchant dodavatel.',
        'The document may be a receipt, an invoice or a payment confirmation. For an invoice, total is ' +
          'the amount due, date the issue date (not the due date) and merchant the supplier.',
      ),
    );
  }
  rules.push(
    pick(
      'Uváděj jen to, co je na účtence skutečně vidět. Nic si nedomýšlej. Co nelze spolehlivě přečíst, vrať jako null.',
      'Give only what is really visible on the receipt. Do not make anything up. What cannot be read reliably, return as null.',
    ),
    pick(
      'Částky piš jako čísla s desetinnou tečkou, bez měny, mezer a oddělovačů tisíců („1 234,50 Kč“ → 1234.50).',
      'Write amounts as numbers with a decimal point, without currency, spaces or thousands separators ' +
        '("1 234,50 Kč" → 1234.50, "$1,234.50" → 1234.50).',
    ),
    pick(
      'total = konečná částka k úhradě po všech slevách, včetně řádku „Zaokrouhlení“ (řádek „Celkem“, „K úhradě“, ' +
        '„Celkem Kč“, „Total“). Nepoužívej mezisoučet, DPH, přijatou hotovost ani vrácené peníze.',
      'total = the final amount to pay after all discounts, including the rounding line ("Rounding", Czech ' +
        '"Zaokrouhlení"; the line "Total", "Amount due", Czech "Celkem", "K úhradě"). Do not use the subtotal, VAT, ' +
        'cash tendered or change.',
    ),
    pick(
      'currency = kód ISO 4217 („Kč“ → CZK, „€“ → EUR). Když měna na účtence není, použij výchozí měnu ze zadání; ' +
        'když není zadaná ani ta, vrať null.',
      'currency = ISO 4217 code ("Kč" → CZK, "€" → EUR, "£" → GBP). When the receipt shows no currency, use the ' +
        'default currency of the request; when there is none either, return null.',
    ),
    pick(
      'date = datum nákupu ve formátu RRRR-MM-DD (na českých účtenkách obvykle DD.MM.RRRR). Chybí-li, vrať null.',
      'date = the purchase date as YYYY-MM-DD (Czech and most European receipts write DD.MM.YYYY, US receipts ' +
        'MM/DD/YYYY). When missing, return null.',
    ),
    pick(
      'items = položky v pořadí jako na účtence: name (název položky), quantity (množství, u vážených položek v kg), ' +
        'amount (cena řádku). Slevy uveď jako samostatné položky se zápornou částkou, „Zaokrouhlení“ jako ' +
        'samostatnou položku se svým znaménkem. Nezahrnuj řádky DPH, mezisoučty, způsob platby ani vrácené peníze.',
      'items = the line items in the order of the receipt: name (as printed), quantity (for weighed items in kg), ' +
        'amount (the line price). Give discounts as separate items with a negative amount, the rounding line as a ' +
        'separate item with its sign. Leave out VAT lines, subtotals, the payment method and change.',
    ),
    pick(
      'merchant = obchodní název prodejce nebo provozovny (ne právnická osoba s IČO, pokud je uveden i obchodní název).',
      'merchant = the trading name of the seller or the shop (not the legal entity with its company number when a ' +
        'trading name is shown as well).',
    ),
    pick(
      'description = krátký český popis transakce do 60 znaků, např. „Nákup potravin – Albert“ nebo „Tankování – Shell“.',
      'description = a short description of the transaction in English, at most 60 characters, even when the ' +
        'receipt is in another language, e.g. "Groceries – Albert" or "Fuel – Shell".',
    ),
  );
  if (categories.mode === 'ENUM') {
    rules.push(
      pick(
        `category = nejvhodnější kategorie z povolených hodnot. Když žádná nesedí, vrať „${none}“.`,
        `category = the best fitting category from the allowed values. When none fits, return "${none}".`,
      ),
    );
  } else if (categories.mode === 'PROMPT_LIST') {
    rules.push(
      pick(
        'category = přesný název nejvhodnější kategorie ze seznamu povolených kategorií v zadání. Když žádná nesedí, vrať null.',
        'category = the exact name of the best fitting category from the list of allowed categories in the request. ' +
          'When none fits, return null.',
      ),
    );
  }
  rules.push(
    pick('confidence = tvoje celková jistota od 0 do 1.', 'confidence = your overall confidence from 0 to 1.'),
    pick(
      'Pokud na obrázku není účtenka, nastav is_receipt na false, items na prázdný seznam, description na prázdný ' +
        'text, confidence na 0 a ostatní pole na null.',
      'When the picture shows no receipt, set is_receipt to false, items to an empty list, description to an empty ' +
        'text, confidence to 0 and the other fields to null.',
    ),
    pick(
      'Neopisuj čísla platebních karet, autorizační kódy ani jiné osobní údaje.',
      'Do not copy payment card numbers, authorisation codes or other personal data.',
    ),
  );
  const head = pick(
    'Jsi asistent pro převod účtenek do osobního účetnictví (Firefly III). ' +
      'Z fotografie vytěž údaje přesně podle zadaného JSON schématu.\nPravidla:',
    'You are an assistant that turns receipts into entries of a personal finance manager (Firefly III). Extract the ' +
      'data from the photo exactly according to the given JSON schema.\nRules:',
  );
  return head + rules.map((rule, i) => `\n${i + 1}. ${rule}`).join('');
}

export function receiptUserPrompt(categories: ReceiptCategories, currency: string | null, today: LocalDate): string {
  let text = pick('Vytěž údaje z této účtenky. Dnešní datum: ', 'Extract the data from this receipt. Today: ') + today + '.';
  if (currency !== null) text += pick(' Výchozí měna: ', ' Default currency: ') + currency + '.';
  if (categories.mode === 'PROMPT_LIST') {
    text += pick('\nPovolené kategorie:', '\nAllowed categories:');
    for (const name of categories.names) text += `\n- ${name}`;
  }
  return text;
}

const ITEM_FIELDS = ['name', 'quantity', 'amount'];
const RECEIPT_FIELDS = ['is_receipt', 'merchant', 'date', 'total', 'currency', 'items', 'description', 'category', 'confidence'];

/**
 * JSON Schema with documented keywords only (type with "null" in a type array, properties, required,
 * additionalProperties, enum, format, items, description). Amounts are numbers. Descriptions in the UI language.
 */
export function receiptSchema(categories: ReceiptCategories): JsonObject {
  const none = ReceiptCategories.NO_CATEGORY;
  const properties: JsonObject = {
    is_receipt: {
      type: 'boolean',
      description: pick('true, pokud je na obrázku účtenka, paragon nebo faktura', 'true when the picture shows a receipt, a till slip or an invoice'),
    },
    merchant: { type: nullableType('string'), description: pick('Obchodní název prodejce nebo provozovny', 'Trading name of the seller or the shop') },
    date: { type: nullableType('string'), format: 'date', description: pick('Datum nákupu RRRR-MM-DD', 'Purchase date YYYY-MM-DD') },
    total: {
      type: nullableType('number'),
      description: pick(
        'Konečná zaplacená částka po slevách včetně zaokrouhlení, desetinná tečka, bez měny',
        'Final amount paid after discounts including rounding, decimal point, without currency',
      ),
    },
    currency: { type: nullableType('string'), description: pick('Kód měny ISO 4217, např. CZK, EUR', 'ISO 4217 currency code, e.g. CZK, EUR') },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity: { type: nullableType('number'), description: pick('Množství (u vážených položek kg)', 'Quantity (kg for weighed items)') },
          amount: { type: nullableType('number'), description: pick('Cena řádku; sleva záporně', 'Line price; a discount is negative') },
        },
        required: [...ITEM_FIELDS],
        additionalProperties: false,
      },
    },
    description: {
      type: 'string',
      description: pick('Krátký český popis transakce, max. 60 znaků', 'Short English description of the transaction, at most 60 characters'),
    },
  };
  if (categories.mode === 'ENUM') {
    properties.category = {
      type: 'string',
      enum: [...categories.names, none],
      description: pick(`Nejvhodnější kategorie, nebo „${none}“, když žádná nesedí`, `The best fitting category, or "${none}" when none fits`),
    };
  } else if (categories.mode === 'PROMPT_LIST') {
    properties.category = {
      type: nullableType('string'),
      description: pick('Přesný název kategorie ze seznamu v zadání, nebo null', 'Exact category name from the list in the request, or null'),
    };
  }
  properties.confidence = { type: 'number', description: pick('Celková jistota 0 až 1', 'Overall confidence 0 to 1') };
  return {
    type: 'object',
    properties,
    required: RECEIPT_FIELDS.filter((f) => f !== 'category' || categories.mode !== 'NONE'),
    additionalProperties: false,
  };
}
