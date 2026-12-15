/*
 * UI language and texts. The texts are the Android app's string resources (tools/import-strings.mjs produces
 * strings.<lang>.json) plus the web-only texts in web.<lang>.json (prefix web_). Keys are the Android resource names,
 * so t('dashboard_title') is R.string.dashboard_title.
 *
 * The language is global, like AppTexts on Android: formatters, the data layer and the demo data read it without a
 * React context. Changing it reloads the page (the Android app recreates its Activity), so nothing keeps texts in the
 * old language.
 */
import enWebBase from './web.en.json';
import csWebBase from './web.cs.json';

// Web-only texts per feature: src/i18n/web/<feature>.en.json and <feature>.cs.json (flat key -> text, prefix web_).
const webFiles = import.meta.glob<Record<string, string>>('./web/*.json', { eager: true, import: 'default' });
function webTexts(lang: 'en' | 'cs'): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [path, texts] of Object.entries(webFiles)) if (path.endsWith(`.${lang}.json`)) Object.assign(merged, texts);
  return merged;
}
const enWeb = { ...enWebBase, ...webTexts('en') };
const csWeb = { ...csWebBase, ...webTexts('cs') };

export type UiLanguage = 'cs' | 'en';

export const LANGUAGES: { tag: UiLanguage; endonym: string }[] = [
  { tag: 'cs', endonym: 'Čeština' },
  { tag: 'en', endonym: 'English' },
];

type Bundle = { strings: Record<string, string>; plurals: Record<string, Record<string, string>> };

// The Android texts of one language are about 170 kB, so only the UI language is loaded (initI18n before rendering).
const STRING_FILES = import.meta.glob<{ strings: Record<string, string>; plurals: Record<string, Record<string, string>> }>('./strings.*.json', { import: 'default' });
const WEB: Record<UiLanguage, Record<string, string>> = { en: enWeb, cs: csWeb };
const BUNDLES: Partial<Record<UiLanguage, Bundle>> = {};

/** Loads the texts of [lang] (once). */
export async function loadLanguage(lang: UiLanguage): Promise<void> {
  if (BUNDLES[lang]) return;
  const data = await STRING_FILES[`./strings.${lang}.json`]();
  BUNDLES[lang] = { strings: { ...data.strings, ...WEB[lang] }, plurals: data.plurals };
}

/** Loads the texts of the UI language; call before the first render. */
export function initI18n(): Promise<void> {
  return loadLanguage(current);
}

const STORAGE_KEY = 'lampyris.language';

function detectLanguage(): UiLanguage {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'cs' || stored === 'en') return stored;
  } catch {
    // storage blocked: fall through
  }
  const nav = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  // English is the default (values/), Czech only for a Czech browser, as on Android.
  return nav.some((l) => l?.toLowerCase().startsWith('cs')) ? 'cs' : 'en';
}

let current: UiLanguage = typeof window === 'undefined' ? 'cs' : detectLanguage();
let pluralRules = new Intl.PluralRules(current);

/** The UI language. */
export function language(): UiLanguage {
  return current;
}

export const isCzech = () => current === 'cs';

/** Whether the user picked the language (otherwise it follows the browser). */
export function languageChosen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Saves the choice and reloads the app in the new language. null = follow the browser. */
export function setLanguage(lang: UiLanguage | null, reload = true): void {
  try {
    if (lang === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // ignore
  }
  if (reload) window.location.reload();
}

/** For tests: switch the language in memory only. */
export function setLanguageForTests(lang: UiLanguage): void {
  current = lang;
  pluralRules = new Intl.PluralRules(lang);
}

/** Fills Android format placeholders: %1$s, %2$d, %s, %d, %%. */
export function formatString(template: string, args: readonly unknown[]): string {
  let next = 0;
  return template.replace(/%(?:(\d+)\$)?([sd%])/g, (match, index: string | undefined, kind: string) => {
    if (kind === '%') return '%';
    const i = index !== undefined ? Number(index) - 1 : next++;
    if (i < 0 || i >= args.length) return match;
    const value = args[i];
    return String(value);
  });
}

/** The text of an Android string resource in the UI language, with its placeholders filled. */
export function t(key: string, ...args: unknown[]): string {
  const text = BUNDLES[current]?.strings[key] ?? BUNDLES.en?.strings[key];
  if (text === undefined) {
    if (import.meta.env?.DEV) console.warn(`Missing text: ${key}`);
    return key;
  }
  return args.length ? formatString(text, args) : text;
}

/** Whether a text exists. */
export function hasText(key: string): boolean {
  return key in (BUNDLES[current]?.strings ?? {});
}

/**
 * A plural resource for [count] (Czech one/few/many/other, English one/other). The arguments default to the count
 * itself, so tp('tx_attachments_count', 3) gives "3 přílohy".
 */
export function tp(key: string, count: number, ...args: unknown[]): string {
  const items = BUNDLES[current]?.plurals[key] ?? BUNDLES.en?.plurals[key];
  if (!items) {
    if (import.meta.env?.DEV) console.warn(`Missing plural: ${key}`);
    return `${key}(${count})`;
  }
  // Android uses "many" for Czech fractions only; whole numbers fall to one/few/other.
  const category = Number.isInteger(count) ? pluralRules.select(count) : 'many';
  const text = items[category] ?? items.other ?? Object.values(items)[0];
  return formatString(text, args.length ? args : [count]);
}

/** [cs] or [en] by the UI language: for short texts that are data rather than UI (demo content). */
export function pick(cs: string, en: string): string {
  return current === 'cs' ? cs : en;
}
