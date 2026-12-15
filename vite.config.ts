/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// Live tests against the Firefly III TEST user (src/test/live): one file at a time (they compare totals before and
// after their own writes), long timeouts, and a final check that nothing named "Lampyris web test" is left.
const live = process.env.FIREFLY_LIVE_TESTS === '1';
const liveTest = live
  ? { fileParallelism: false, testTimeout: 120_000, hookTimeout: 180_000, globalSetup: ['src/test/liveGlobalSetup.ts'] }
  : {};

// In development Vite serves the app and forwards /proxy/* and /imap/* to the Node server (npm run dev:server, port 8080),
// which talks to Firefly III. In production the Node server serves the built files itself.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: true,
    port: 5173,
    proxy: { '/proxy': 'http://localhost:8080', '/imap': 'http://localhost:8080', '/config.json': 'http://localhost:8080' },
  },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['src/**/*.test.ts'], setupFiles: ['src/test/setup.ts'], ...liveTest },
});
