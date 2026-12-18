# Lampyris web

**English** | [Čeština](README-cs.md)

The web version of [Lampyris](https://www.lampyris.app), an unofficial client for your own
[Firefly III](https://firefly-iii.org) server. It has the same screens as the
[Android app](https://github.com/vymak/lampyris): overview with charts,
transactions (search, filters, splits, foreign currency, attachments, links), accounts, budgets, categories, tags,
groups, piggy banks, subscriptions, recurring transactions, rules, statistics, cash flow, spending calendar,
templates and CSV export, in English and Czech, with the Lampyris Dark theme (light theme optional). A **Demo** mode
shows the app on sample data without a server; try it online at **[demo.lampyris.app](https://demo.lampyris.app)**.

It runs as one small Docker container. It is verified against the Firefly III REST API v1 of v6.7.15, like the
Android app.

Project website: [www.lampyris.app](https://www.lampyris.app) · Android app:
[github.com/vymak/lampyris](https://github.com/vymak/lampyris)

Lampyris is an unofficial client. It is not affiliated with the Firefly III project or its author.

## Install with Docker

```bash
git clone <this repository> lampyris-web && cd lampyris-web
docker compose up -d --build
```

First tell the container which Firefly III it may talk to: set `FIREFLY_URL` in `docker-compose.yml` (see
Configuration). Until then only the demo works. Then open `http://<host>:8090` and enter a Personal Access Token, or
try the demo.

Or without compose:

```bash
docker build -t lampyris-web .
docker run -d --name lampyris-web -p 8090:8080 -e FIREFLY_URL=http://firefly-iii:8080 --read-only lampyris-web
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `FIREFLY_URL` | – | The address of your Firefly III **as the container reaches it** (e.g. `http://firefly-iii:8080` in the same Docker network). With it, users only enter a token and the container talks to no other server. **Recommended whenever the app is reachable from the internet.** |
| `ALLOWED_SERVERS` | – | Without `FIREFLY_URL`: comma-separated server addresses users may connect to (they type one of them in the app). |
| `ALLOW_ANY_SERVER` | `false` | `true` lets users type any address (link-local ones such as `169.254.169.254` excepted). Only for an installation that cannot be reached from outside: whoever reaches the app can make the container send requests to any server it can reach, your local network included. With none of the three set, the app connects to no server. |
| `PORT` | `8080` | Port inside the container. |
| `UPSTREAM_TIMEOUT` | `60` | Seconds to wait for Firefly III. |
| `DEMO_ENABLED` | `true` | `false` hides "Try the demo" (an installation only for real data). |
| `DEMO_ONLY` | `false` | `true` makes a public demo: "Try the demo" comes first and the sign-in form stays visible but disabled under a note that this is a demo. The container then reaches no Firefly III and reads no mail, whatever `FIREFLY_URL`, `ALLOWED_SERVERS`, `ALLOW_ANY_SERVER` or `IMAP_ENABLED` say. |
| `IMAP_ENABLED` | `false` | `true` turns on the e-mail statement sync (see below). Needs `FIREFLY_URL`. |
| `IMAP_ALLOWED_HOSTS` | any public host, ports 993 and 143 | Comma-separated mail servers the container may reach: `host` (ports 993 and 143) or `host:port`, e.g. `imap.gmail.com,imap.seznam.cz`. **Recommended.** Without it the container refuses IP addresses and any name that resolves to an address of a local network, loopback or link-local, and connects to the address it checked. A mail server in your own network has to be listed here. |
| `IMAP_REQUIRE_HTTPS` | `true` | The IMAP endpoints accept only requests that came over HTTPS (`X-Forwarded-Proto: https` or `Forwarded: proto=https` from a trusted reverse proxy, see `TRUST_PROXY`) or from the container itself. `false` only for tests. |
| `TRUST_PROXY` | private networks | Who may tell the container that a request came over HTTPS: by default clients from loopback and private networks (a proxy on the same host or in the Docker network); a comma-separated list of the proxy's addresses or CIDR ranges (e.g. `172.18.0.5`) to trust only that one; `false` for nobody. The value the proxy appended counts, not one the client sent. |

### How it works and what stays where

- Browsers cannot call Firefly III directly (it sends no CORS headers), so the container serves the app and forwards
  its API calls (`/proxy/api/v1/…`) to your Firefly III. The token only passes through; the container stores and logs
  nothing.
- The token (and optional custom headers for a gateway such as Cloudflare Access) is stored in your browser,
  encrypted with an AES key that the browser keeps non-extractable. Browsers allow that only over HTTPS (or on
  localhost): opened as plain http on a LAN address, the app stores the token unencrypted and says so. Without "Remember on this device" it is kept only
  until the tab closes. Signing out removes it and the key.
- Nothing else is contacted (fonts and icons are part of the app), except the Google Gemini API once you set up the
  optional AI, and your mail server when you turn on the optional statements from e-mail (below).
- Put the app behind HTTPS (a reverse proxy) when you use it outside your home network. The warning on the sign-in
  page expands **How to turn on HTTPS**, with a Caddyfile and an nginx block for the address the app is open on. In
  short, with [Caddy](https://caddyserver.com), which gets the certificate itself:

  ```
  lampyris.example.com {
    reverse_proxy 127.0.0.1:8090
  }
  ```

  Publish the container port only to the proxy (`"127.0.0.1:8090:8080"` in `docker-compose.yml`), and send
  `X-Forwarded-Proto: https` from any other proxy.

### Connecting to your server

1. In Firefly III, open **Options → Profile → Remote access and tokens**.
2. Under **Personal Access Tokens**, create a new token, for example "Lampyris web", and copy it.
3. In Lampyris, enter the server address (unless `FIREFLY_URL` is set) and paste the token. The app checks the
   connection before it saves anything. For an `http://` address outside a local network it asks once more: the
   token and your data would travel unencrypted between this container and your server.

## Only in the web version

- **Desktop layout** (from 1100 px): a labelled side menu, lists with their detail side by side (transactions,
  accounts, budgets, rules, piggy banks, subscriptions …) and the transaction editor in a side panel, so the list stays
  in view.
- **AI chat beside every page** (desktop, with the AI set up): "Chat with AI" in the side menu, the sparkle on the
  Overview or `C` docks the chat at the right edge, where it stays while you move between pages (below 1400 px the
  side menu narrows to a rail meanwhile). Each question also sends what you have open (the screen's title, an open
  detail, the list's filters) as a note from the app, so "this account" or "this budget" means the one on screen, and
  the empty panel offers questions about that screen.
- **Own date picker**: dates are typed in your language's format (`18. 12. 2026`, `Dec 18, 2026`, also `2026-12-18`)
  or picked from a calendar (month arrows, a year list, Today, arrow keys), the same in every browser.
- **Colour** (Settings → Colour): the Lampyris colours or rose, orange, yellow, green, blue or violet, in the light and
  the dark theme.
- **Transactions as a table** on desktop: sorting (Firefly III cannot sort transactions, so "Sort all" loads the
  remaining pages first, up to 2,000 transactions), inline edits of category, budget and tags, and
  multi-select with bulk actions (set category or budget, add or remove tags, delete) with a result for every
  transaction. Firefly III has no bulk API for these, so they run transaction by transaction; rules do not run.
- **Quick search** (Ctrl+K or ⌘K, the search entry in the side menu, the magnifier on the Overview on any screen
  size): one field for actions (new expense, income or transfer, statement import, receipts, e-mail sync, settings,
  sign out, hide amounts, theme), every page of the side menu, your accounts with balances, categories, budgets,
  tags, piggy banks, subscriptions, recurring transactions, templates, groups, rules, shops and payers, and transactions through the Firefly III search (its syntax such as
  `category:Groceries amount_more:100` works as typed; "Show all results" opens the transaction list). Diacritics do
  not matter, recent items show when the field is empty, Hide amounts is respected.
- **Keyboard shortcuts**: `/` search the list, `N` new transaction, `C` the AI chat beside the page, `G` then `P`/`T`/`U`/`R` Overview, Transactions,
  Accounts, Budgets, `Esc` closes a dialog, the detail panel or the editor, `Ctrl+Enter` saves an editor, `↑`/`↓` and
  `Enter` in every list, `?` lists them all (also in Settings). They do nothing while you type in a field
  (except `Ctrl+Enter` and `Esc`) or while a dialog is open.
- **Bank statement import** (More → Import výpisu): KB+ and ČSOB CSV, ISO 20022 camt.053 (ČSOB "SEPA XML") and GPC
  (ABO). It preselects the account, finds transactions already in Firefly III (bank id, amount and date),
  recognises transfers between your own accounts, suggests category, budget and counterparty from your rules and
  earlier transactions, and writes the rows you approve with the bank id, so a second import of the same statement
  finds them. A statement whose items do not add up to its balances is refused with the line and the reason.
- **Budget planning** (Budgets → the calendar icon, or the side menu): the limits of the coming months in one table
  beside what the last months cost. Fill a month by copying the one before or from the average spending, and see what is
  left to assign of the expected income (the average of the last three whole months, or your own number). A list of the
  changes is shown for confirmation before anything is written to Firefly III.
- **Monthly comparison** (More → Monthly comparison): categories, budgets, merchants or tags by month with the average
  and the sum, or as the change against the same month a year ago. An amount leads to its transactions and the table
  downloads as CSV.
- **Account reconciliation** (account detail → reconcile with a statement, or after an import): enter the period and the
  balances of the statement and tick off the transactions; the app keeps the difference up to date and names the
  transaction that explains it. A virtual balance of the account is left out, as no statement has it. Confirming marks the transactions as reconciled in Firefly III, can book the rest as a
  correction and saves the result as a **PDF report**. A correction that counts neither as income nor as an expense is
  possible through the API only after one was made for the account in Firefly III's own web UI; until then the app offers
  an ordinary withdrawal or deposit.
- **Financial overview as PDF** (Export → Overview): income and expenses, a comparison with the period before, categories,
  merchants, budgets, account balances and optionally every transaction. Made in the browser, sent nowhere.
- **Statements from e-mail** (optional, see below): the import fetches the statements your bank e-mails you; import
  all of them at once or each one alone.
- **Receipts by drag and drop or Ctrl+V**: drop an image or PDF anywhere on the transaction editor or the transaction
  detail, or paste a screenshot or copied image, and it is attached (in a text field Ctrl+V still pastes text). With
  the AI set up, the editor offers **Vytěžit** right away.
- **A batch of receipts** (More → Účtenky): drop, pick, paste or share many photos and PDFs at once. Each becomes a
  row with a thumbnail; the AI reads them two at a time (after the receipt consent) and proposes the withdrawal (date,
  amount, merchant, description, category, the default account, the items in the notes, its warnings). Edit any row
  next to its receipt, then **Save selected** creates the withdrawals one by one with the receipt attached and a
  result per row; failed rows stay. When the payment is already in Firefly III (the same amount and currency, up to 2
  days after the receipt, a similar counterparty), the receipt is **attached to it** and only an empty category and budget are filled in;
  an uncertain match (another counterparty, a payment before the day of the receipt, or booked up to 7 days later) has to be confirmed, and a new transaction
  can always be chosen. A receipt that is in the list twice is flagged and not selected. Without the AI the rows are
  filled in by hand. A receipt in another currency keeps its total as the foreign amount and asks for the amount in
  the account's currency.
- **Installable app (PWA)**, see below: own window and icon, offline start, "Share to Lampyris".

## Install as an app (PWA)

Over HTTPS (or on localhost) the web version is an installable app: **Settings → Web app → Install app** in Chrome
and Edge (Android and desktop; the overview also offers it once), or **Share → Add to Home Screen** in Safari on
iPhone and iPad. Over plain http on a LAN address browsers allow none of this; the app then works as before.

- **Starts offline and faster**: a service worker keeps the app's files (about 2.5 MB per version). The page itself is
  always loaded from the server first, so a new release is used on the next start; an open window shows "A new
  version is available · Reload". Your data is not part of this cache: the Firefly III proxy (`/proxy/*`), the
  e-mail sync (`/imap/*`) and `/config.json` always go to the network.
- **Share to Lampyris** (Android): photos and PDFs shared from the gallery, files or another app land in the installed
  app's receipts screen (a shared text goes into their notes; a text shared alone is shown there to copy). Shared
  files are read with the AI only after you tap Extract, never on their own. They wait
  in the browser (IndexedDB) and are dropped after a day if not used. Limits: 20 files of up to 20 MB each per share
  (the attachment limit); a larger file or one beyond 20 is not kept, and the receipts screen gets a note naming it.
  The very first share right after installing can be lost if the service worker is not active yet (the server then
  only opens the receipts screen; it never stores files). Sharing into the app is a feature of Chrome on Android (and
  ChromeOS); Safari and desktop browsers do not offer it.
- **Offline reading** (opt-in, **Settings → Web app → Offline reading**, off by default): the last loaded answers of
  Firefly III are kept in the browser, encrypted with a non-extractable key (like the token), so the screens can be
  read without a connection; a banner says the data is from the time it was saved. Only answer bodies are kept, never
  the token. Nothing is stored while amounts are hidden, without HTTPS or when the sign-in is not remembered on the
  device. Signing out or turning it off deletes everything (sign-out also turns it off again). Changes need a
  connection; offline, the app says "You are offline" instead of a server error.
- The server sends `/sw.js` and the manifests with `Cache-Control: no-cache`; behind a reverse proxy, do not cache
  them longer. `POST /share-target` must reach the container (it does with a plain proxy host).

## Statements from e-mail (optional)

If your bank sends statements by e-mail (for example the daily "SEPA XML" or GPC statements of ČSOB internet
banking), the import can fetch them from your mailbox over IMAP: **Import výpisu → Sync from e-mail**.

1. On the server: `IMAP_ENABLED=true` (with `FIREFLY_URL`), ideally `IMAP_ALLOWED_HOSTS`, and the app behind HTTPS.
2. In **Settings → E-mail statements** set up the mailbox: Gmail (`imap.gmail.com`, an app password), Seznam
   (`imap.seznam.cz`, IMAP must be allowed in the Seznam Email settings), iCloud (`imap.mail.me.com`, an
   app-specific password) or any IMAP server with TLS (993) or STARTTLS (143). Outlook and Microsoft 365 need OAuth
   and are not supported yet. Test the connection, then add a rule per bank: the sender (`*@csob.cz`), optionally
   a text of the subject, the folder, the attachment types (GPC, XML, CSV, TXT) and a password for protected ZIPs.
   A rule can also read **card payments from the text of the e-mail**: for ČSOB ("Moje info - Platba kartou", several
   payments in one e-mail included) right in the browser without AI, for another bank through the Google Gemini API
   (your own key and a separate consent; account numbers are hidden first). These are authorisations: when the payment
   later comes in a statement, the import recognises it by amount and date; check a different booked amount (foreign
   currency, tips) or a cancelled payment yourself.
3. **Sync from e-mail** finds the e-mails matching your rules that were not processed yet, unpacks ZIP attachments
   (plain, ZipCrypto or WinZip AES with the rule's password) and shows one review per statement, grouped by e-mail; a
   file that cannot be read shows its error without blocking the others. After the import, an e-mail whose rows are
   all in Firefly III gets the IMAP keyword `$LampyrisImported` (optionally also marked as read or moved to a folder),
   so the next sync skips it; e-mails with errors or rows left out stay for the next sync. A mail server without
   custom keywords is handled by remembering the processed e-mails in the browser (the app says so).

What stays where: the mailbox address, user and rules are stored in the browser, the mail password and the ZIP
passwords encrypted like the Firefly III token. The browser sends them with each sync request to this container
only, which logs in to your mail server, does the work and forgets them (never stored, never logged). The
container accepts these requests only over HTTPS and only with a Firefly III token that your `FIREFLY_URL` accepts,
so knowing the app's address is not enough to use it as a mail client. Without a secure context (plain http on a
LAN address) the app does not offer the feature at all. PDF statements are not read.

## Artificial intelligence (optional)

With your own [Google AI Studio](https://aistudio.google.com/app/apikey) key (**Settings → Artificial intelligence**)
the web version reads receipts and invoices (a photo or PDF), turns a typed or dictated sentence into a transaction,
suggests rules for uncategorised transactions, fills in missing categories and budgets in the import review and answers questions about your data in a chat. Unlike the Android
app, no purchase is needed. Each feature asks for its own consent before anything is sent; the browser then talks to
the Google Gemini API directly (the key never passes through the Lampyris container) and the chat can only read your
data, never change it. The key is stored encrypted in the browser like the Firefly III token.

## Not in the web version

Everything that only exists on a phone: widget, notifications, payments from notifications, the watch app and the
biometric lock. Sharing into the app works only in the installed app (PWA, Chrome on Android), see above.

## Development

Node 24.

```bash
npm install
npm run dev:server   # the proxy server on :8080 (terminal 1)
npm run dev          # Vite on :5173 (terminal 2)
npm test             # vitest
npm run test:imap    # the IMAP endpoints against GreenMail in Docker (tools/greenmail-certs.sh makes a test CA)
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
`<namespace>/lampyris-web-app` as `latest` and, with a version, also under that tag. `IMAGE_NAMESPACE` comes from `.env`
(copy `.env.example`) and may list several registries separated by spaces (`gitea.vymak.cz/vymak ghcr.io/vymak`); the
image is built once and pushed to each. Log in to each once with `docker login <registry>`; for ghcr.io use a token
with `write:packages`, for example `gh auth token | docker login ghcr.io -u <user> --password-stdin`. The script stops
before the build when a login is missing, refuses uncommitted changes, and `DRY_RUN=1` builds without pushing. Run the end-to-end tests (`tools/e2e-docker.sh`, with `LIVE=1` against the test
server) before a release.

## License

[PolyForm Strict License 1.0.0](LICENSE.md), like the Android app: free for noncommercial use.

## Support

Lampyris is free and has no ads. If it saves you time and you want to support further development, you can buy me
a coffee on [Ko-fi](https://ko-fi.com/vymak) or [Buy Me a Coffee](https://buymeacoffee.com/vymetalikl5), or use the
**Sponsor** button at the top of this repository.

[![Support me on Ko-fi](https://img.shields.io/badge/Ko--fi-support%20me-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/vymak)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support%20me-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/vymetalikl5)
