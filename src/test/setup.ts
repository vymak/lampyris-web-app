// Vitest: both languages' texts are loaded before any test, so tests can switch with setLanguageForTests().
import { loadLanguage } from '@/i18n/i18n';

await loadLanguage('cs');
await loadLanguage('en');
