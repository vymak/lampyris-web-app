/*
 * End-to-end tests in a real browser (Chromium). `npm run e2e` builds the app and runs every page in Demo mode;
 * `npm run e2e:live` also runs the specs against the Firefly III TEST user from test-server.env (see src/test/live.ts
 * for the safety rules). The web server is the production one (server/server.mjs) on port 8095.
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  // Live runs only: afterwards nothing named "Lampyris web test" may be left on the test user.
  globalTeardown: './e2e/liveTeardown.ts',
  use: {
    baseURL: 'http://localhost:8095',
    locale: 'cs-CZ',
    timezoneId: 'Europe/Prague',
    // No traces in live runs: they would record the Authorization header of every request.
    trace: process.env.FIREFLY_LIVE_TESTS === '1' ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'], browserName: 'chromium' } },
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 }, browserName: 'chromium' } },
  ],
  webServer: {
    command: 'PORT=8095 node server/server.mjs',
    url: 'http://localhost:8095/healthz',
    reuseExistingServer: false,
  },
});
