/*
 * Starts the PWA parts before the first render: the manifest in the UI language, the install prompt (the browser may
 * offer it early), offline reading in the API client and the service worker.
 */
import { language } from '@/i18n/i18n';
import { captureInstallPrompt } from './install';
import { installOfflineReading } from './offlineReading';
import { registerServiceWorker } from './serviceWorker';

/** The manifest of the UI language: the installed app's name, description and shortcuts follow it. */
export function manifestHref(lang: string): string {
  return lang === 'cs' ? '/manifest.cs.webmanifest' : '/manifest.webmanifest';
}

export function initPwa(): void {
  document.querySelector('link[rel="manifest"]')?.setAttribute('href', manifestHref(language()));
  captureInstallPrompt();
  installOfflineReading();
  if (document.readyState === 'complete') void registerServiceWorker();
  else window.addEventListener('load', () => void registerServiceWorker(), { once: true });
}
