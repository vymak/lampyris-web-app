/*
 * End-to-end tests in a real browser (Chromium). `npm run e2e` builds the app and runs every page in Demo mode;
 * `npm run e2e:live` also runs the specs against the Firefly III TEST user from test-server.env (see src/test/live.ts
 * for the safety rules). The web server is the production one (server/server.mjs) on port 8095.
 *
 * E-mail statement sync (e2e/imap.spec.ts): with GREENMAIL_HOST set (tools/e2e-docker.sh starts GreenMail in a Docker
 * network), a second web server on port 8097 has IMAP_ENABLED=true, FIREFLY_URL pointing at a fake Firefly III on
 * port 8098 (only the token check) and trusts the test CA through NODE_EXTRA_CA_CERTS.
 */
import { defineConfig, devices } from '@playwright/test';

const GREENMAIL = process.env.GREENMAIL_HOST;
const imapServers = GREENMAIL
  ? [
      { command: 'PORT=8098 node e2e/fakeFirefly.mjs', url: 'http://localhost:8098/healthz', reuseExistingServer: false },
      {
        command: `PORT=8097 FIREFLY_URL=http://localhost:8098 IMAP_ENABLED=true IMAP_ALLOWED_HOSTS=${GREENMAIL}:3993,${GREENMAIL}:3143 node server/server.mjs`,
        url: 'http://localhost:8097/healthz',
        reuseExistingServer: false,
      },
    ]
  : [];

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
  webServer: [
    {
      // The live specs type the address of the test server in the onboarding.
      command: 'PORT=8095 ALLOW_ANY_SERVER=true node server/server.mjs',
      url: 'http://localhost:8095/healthz',
      reuseExistingServer: false,
    },
    ...imapServers,
  ],
});
