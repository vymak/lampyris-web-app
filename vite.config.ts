/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The PDF library, its fonts and the logo: over 1 MB that most visits never use. */
const PDF_FILES = /\.ttf$|\/pdfDocument-|\/lampyris-logo-/;

/**
 * The service worker (public/sw.js) gets the build's file list and a version: every file of assets/ (except the .woff
 * fallbacks of the .woff2 fonts and what only the PDF documents need) is precached, so the whole app starts offline, and the version (a hash of the file
 * names and of the shell files) changes with every build that changes anything, so the browser installs the new
 * worker and the app offers "Reload".
 */
function swPrecache(): Plugin {
  return {
    name: 'lampyris-sw-precache',
    apply: 'build',
    writeBundle(options, bundle) {
      const outDir = resolve(options.dir ?? 'dist');
      const swFile = join(outDir, 'sw.js');
      if (!existsSync(swFile)) return;
      const assets = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && !f.endsWith('.woff') && !f.endsWith('.map') && !PDF_FILES.test(f))
        .sort()
        .map((f) => `/${f}`);
      const hash = createHash('sha256');
      for (const f of assets) hash.update(f);
      for (const f of ['index.html', 'manifest.webmanifest', 'manifest.cs.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) {
        const file = join(outDir, f);
        if (existsSync(file)) hash.update(readFileSync(file));
      }
      const source = readFileSync(swFile, 'utf8');
      hash.update(source);
      const out = source
        .replace("'__LAMPYRIS_SW_VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 16)))
        .replace('/*__LAMPYRIS_PRECACHE__*/ []', JSON.stringify(assets));
      writeFileSync(swFile, out);
    },
  };
}

// Live tests against the Firefly III TEST user (src/test/live): one file at a time (they compare totals before and
// after their own writes), long timeouts, and a final check that nothing named "Lampyris web test" is left.
const live = process.env.FIREFLY_LIVE_TESTS === '1';
const liveTest = live
  ? { fileParallelism: false, testTimeout: 120_000, hookTimeout: 180_000, globalSetup: ['src/test/liveGlobalSetup.ts'] }
  : {};

// In development Vite serves the app and forwards /proxy/* and /imap/* to the Node server (npm run dev:server, port 8080),
// which talks to Firefly III. In production the Node server serves the built files itself.
export default defineConfig({
  plugins: [react(), swPrecache()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Optional parts of jsPDF (HTML and SVG rendering) that the PDF documents do not use: keep them out of the build.
      ...Object.fromEntries(['html2canvas', 'canvg', 'dompurify'].map((name) => [name, fileURLToPath(new URL('./src/lib/pdf/unused.ts', import.meta.url))])),
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: { '/proxy': 'http://localhost:8080', '/imap': 'http://localhost:8080', '/config.json': 'http://localhost:8080' },
  },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1500 },
  test: { environment: 'node', include: ['src/**/*.test.ts'], setupFiles: ['src/test/setup.ts'], ...liveTest },
});
