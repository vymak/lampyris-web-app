/*
 * The app root (Android: ui/AppRoot.kt): theme, the onboarding gate, the data source and the router.
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { appRoutes } from './routes';
import { DataProvider } from './data';
import { SnackbarProvider } from '@/ui/components/Snackbar';
import { LoadingState } from '@/ui/components/States';
import { useSettings, loadCredentials, signOut, type Credentials, type ThemeMode, type AccentColor } from '@/data/settings';
import { fetchServerConfig, type ApiConfig } from '@/data/api/http';
import { demoDataSource, serverDataSource } from '@/data/dataSource';
import type { DataSource } from '@/domain/repository';
import OnboardingScreen from '@/screens/onboarding/OnboardingScreen';
import { language } from '@/i18n/i18n';
import { PwaUpdates } from '@/pwa/PwaUi';

export interface WebConfig extends ApiConfig {
  version: string;
  /** false: the installation hides the demo (DEMO_ENABLED=false on the server). */
  demo: boolean;
  /** A public demo (DEMO_ONLY=true): the sign-in form is disabled and only the demo runs. */
  demoOnly: boolean;
  /** The e-mail statement sync is on (IMAP_ENABLED=true and FIREFLY_URL on the server). */
  imap: boolean;
}

const ConfigContext = createContext<WebConfig>({ fixedServer: null, version: 'dev', demo: true, demoOnly: false, imap: false });

/** The web server's configuration (/config.json): fixed Firefly III address, version. */
export function useWebConfig(): WebConfig {
  return useContext(ConfigContext);
}

function useApplyTheme(mode: ThemeMode, accent: AccentColor) {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = mode === 'dark' || (mode === 'system' && media.matches);
      const root = document.documentElement;
      root.dataset.theme = dark ? 'dark' : 'light';
      root.dataset.accent = accent;
      // The browser's bar takes the page background (with an accent, as computed from theme.css).
      const background = accent === 'lampyris' ? (dark ? '#081e26' : '#f4fafb') : getComputedStyle(root).getPropertyValue('--background').trim();
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background || (dark ? '#081e26' : '#f4fafb'));
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [mode, accent]);
}

function ConnectedApp({ source }: { source: DataSource }) {
  const router = useMemo(() => createBrowserRouter(appRoutes), []);
  return (
    <DataProvider source={source}>
      <RouterProvider router={router} />
    </DataProvider>
  );
}

export function App() {
  const settings = useSettings();
  useApplyTheme(settings.themeMode, settings.accentColor ?? 'lampyris');
  const [config, setConfig] = useState<WebConfig | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null | undefined>(undefined);

  useEffect(() => {
    document.documentElement.lang = language();
    void fetchServerConfig().then(setConfig);
  }, []);

  useEffect(() => {
    if (settings.connectionMode !== 'server') {
      setCredentials(null);
      return;
    }
    let cancelled = false;
    void loadCredentials().then(async (c) => {
      if (cancelled) return;
      // The tab-only token is gone (tab closed) or the key was lost: back to onboarding.
      // Not announced to the other tabs: a tab-only token missing here says nothing about theirs.
      if (!c) await signOut({ otherTabs: false });
      setCredentials(c);
    });
    return () => {
      cancelled = true;
    };
  }, [settings.connectionMode, settings.serverUrl]);

  // undefined = still being created; null = not connected (onboarding).
  const [source, setSource] = useState<DataSource | null | undefined>(undefined);
  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    let pending: Promise<DataSource | null>;
    // A demo started before the installation turned the demo off falls back to the onboarding.
    if (settings.connectionMode === 'demo' && config.demo) pending = demoDataSource();
    // A public demo signs in nowhere: saved credentials from before fall back to the onboarding.
    else if (settings.connectionMode === 'server' && config.demoOnly) pending = Promise.resolve(null);
    else if (settings.connectionMode === 'server' && credentials) pending = serverDataSource(credentials, config);
    else if (settings.connectionMode === 'server' && credentials === undefined) return;
    else pending = Promise.resolve(null);
    setSource(undefined);
    void pending.then((s) => {
      if (!cancelled) setSource(s);
    });
    return () => {
      cancelled = true;
    };
    // A new language reloads the page, so the demo data is seeded again in it.
  }, [config, settings.connectionMode, credentials]);

  let content;
  if (!config || source === undefined) content = <LoadingState />;
  else if (!source) content = <OnboardingScreen />;
  else content = <ConnectedApp key={`${settings.connectionMode}:${settings.serverUrl ?? ''}`} source={source} />;

  return (
    <ConfigContext.Provider value={config ?? { fixedServer: null, version: 'dev', demo: true, demoOnly: false, imap: false }}>
      <SnackbarProvider>
        {content}
        <PwaUpdates />
      </SnackbarProvider>
    </ConfigContext.Provider>
  );
}
