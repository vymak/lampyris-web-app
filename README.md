# Lampyris web

**English** | [Čeština](README.cs.md)

The web version of [Lampyris](https://www.lampyris.app), an unofficial client for your own
[Firefly III](https://firefly-iii.org) server. It has the same screens as the Android app: overview with charts,
transactions (search, filters, splits, foreign currency, attachments, links), accounts, budgets, categories, tags,
groups, piggy banks, subscriptions, recurring transactions, rules, statistics, cash flow, spending calendar,
templates and CSV export, in English and Czech, with the Lampyris Dark theme (light theme optional). A **Demo** mode
shows the app on sample data without a server.

It runs as one small Docker container. It is verified against the Firefly III REST API v1 of v6.7.15, like the
Android app.

Lampyris is an unofficial client. It is not affiliated with the Firefly III project or its author.

## Install with Docker

```bash
git clone <this repository> lampyris-web && cd lampyris-web
docker compose up -d --build
```

Open `http://<host>:8090`, enter your Firefly III address and a Personal Access Token, or try the demo.

Or without compose:

```bash
docker build -t lampyris-web .
docker run -d --name lampyris-web -p 8090:8080 -e FIREFLY_URL=http://firefly-iii:8080 --read-only lampyris-web
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `FIREFLY_URL` | – | The address of your Firefly III **as the container reaches it** (e.g. `http://firefly-iii:8080` in the same Docker network). With it, users only enter a token and the container talks to no other server. **Recommended whenever the app is reachable from the internet.** |
| `ALLOWED_SERVERS` | any | Without `FIREFLY_URL`: comma-separated server addresses users may connect to. |
| `PORT` | `8080` | Port inside the container. |
| `UPSTREAM_TIMEOUT` | `60` | Seconds to wait for Firefly III. |
| `DEMO_ENABLED` | `true` | `false` hides "Try the demo" (an installation only for real data). |

### How it works and what stays where

- Browsers cannot call Firefly III directly (it sends no CORS headers), so the container serves the app and forwards
  its API calls (`/proxy/api/v1/…`) to your Firefly III. The token only passes through; the container stores and logs
  nothing.
- The token (and optional custom headers for a gateway such as Cloudflare Access) is stored in your browser,
  encrypted with an AES key that the browser keeps non-extractable. Browsers allow that only over HTTPS (or on
  localhost): opened as plain http on a LAN address, the app stores the token unencrypted and says so. Without "Remember on this device" it is kept only
  until the tab closes. Signing out removes it and the key.
- Nothing else is contacted (fonts and icons are part of the app), except the Google Gemini API once you set up the
  optional AI.
- Put the app behind HTTPS (a reverse proxy) when you use it outside your home network.

### Connecting to your server

1. In Firefly III, open **Options → Profile → Remote access and tokens**.
2. Under **Personal Access Tokens**, create a new token, for example "Lampyris web", and copy it.
3. In Lampyris, enter the server address (unless `FIREFLY_URL` is set) and paste the token. The app checks the
   connection before it saves anything.

## Only in the web version

- **Desktop layout** (from 1100 px): a labelled side menu, lists with their detail side by side (transactions,
  accounts, budgets, rules) and the transaction editor in a side panel, so the list stays in view.
- **Transactions as a table** on desktop: sorting of the loaded rows, inline edits of category, budget and tags, and
  multi-select with bulk actions (set category or budget, add or remove tags, delete) with a result for every
  transaction. Firefly III has no bulk API for these, so they run transaction by transaction; rules do not run.
- **Bank statement import** (More → Import výpisu): KB+ and ČSOB CSV, ISO 20022 camt.053 (ČSOB "SEPA XML") and GPC
  (ABO). It preselects the account, finds transactions already in Firefly III (bank id, amount and date),
  recognises transfers between your own accounts, suggests category, budget and counterparty from your rules and
  earlier transactions, and writes the rows you approve with the bank id, so a second import of the same statement
  finds them. A statement whose items do not add up to its balances is refused with the line and the reason.

## Artificial intelligence (optional)

With your own [Google AI Studio](https://aistudio.google.com/app/apikey) key (**Settings → Artificial intelligence**)
the web version reads receipts and invoices (a photo or PDF), turns a typed or dictated sentence into a transaction,
suggests rules for uncategorised transactions and answers questions about your data in a chat. Unlike the Android
app, no purchase is needed. Each feature asks for its own consent before anything is sent; the browser then talks to
the Google Gemini API directly (the key never passes through the Lampyris container) and the chat can only read your
data, never change it. The key is stored encrypted in the browser like the Firefly III token.

## Not in the web version

Everything that only exists on a phone: widget, notifications, payments from notifications, sharing into the app,
the watch app and the biometric lock.

## Development

Node 24.

```bash
npm install
npm run dev:server   # the proxy server on :8080 (terminal 1)
npm run dev          # Vite on :5173 (terminal 2)
npm test             # vitest
npm run typecheck
npm run build        # dist/, served by `npm start`
npm run strings      # re-import the texts from the Android app's string resources
```

- [docs/WEB_PORTING_GUIDE.md](docs/WEB_PORTING_GUIDE.md): structure, components and conventions.
- Texts come from the Android app (`tools/import-strings.mjs` → `src/i18n/strings.*.json`); web-only texts are in
  `src/i18n/web*.json`.
- Icons are the Material Icons of the Android app (`tools/icons.txt` → `node tools/gen-icons.mjs`).

## Release

`bin/release.sh [version]` builds the production image (type check and unit tests included) and pushes it to
`$IMAGE_NAMESPACE/lampyris-web-app` as `latest` and, with a version, also under that tag. `IMAGE_NAMESPACE` comes from
`.env` (copy `.env.example`); log in once with `docker login gitea.vymak.cz`. It refuses uncommitted changes, and
`DRY_RUN=1` builds without pushing. Run the end-to-end tests (`tools/e2e-docker.sh`, with `LIVE=1` against the test
server) before a release.

## License

[PolyForm Strict License 1.0.0](LICENSE.md), like the Android app: free for noncommercial use.
