# Lampyris web: roadmap

Ideas for the web app beyond the Android port (agreed with the owner on 2026-12-15). Status: `[ ]` open,
`[~]` in progress, `[x]` done.

## UI/UX for larger screens

1. `[x]` **Use the width of the screen.** List and detail side by side (transactions, accounts, budgets, rules) from
   desktop width; the list keeps its place while a detail opens on the right.
2. `[x]` **Transactions as a table on desktop.** Columns date, description, counterparty, category, budget, tags,
   amount; day separators with day totals in date order; sorting of the loaded rows (the UI says so); the filters
   above the header; inline edit of category, budget and tags; columns hide while a detail is open. Phones and
   tablets keep today's list (`src/screens/transactions/TransactionTable.tsx`, `tableLogic.ts`).
   - `[x]` Sorting across all pages: the Firefly III API cannot sort transactions (v6.7.21: `/transactions` and
     `/search/transactions` take no `sort`; `allowed_sort_parameters` lists only Account, Category and Bill), so a sorted
     table offers "Seřadit všechny", which loads the remaining pages one after another (with Stop, at most
     `MAX_SORT_PAGES` = 40 pages) and sorts them in the browser (`usePagedTransactions.loadAll`).
3. `[x]` **A labelled side menu instead of "More".** Every section one click away on desktop.
4. `[x]` **The editor in a side panel** over the list on desktop, so the context stays.
5. `[x]` **Quick search (Ctrl+K)** across transactions, accounts, categories, tags and actions ("new transfer").
   The command palette (`src/screens/palette`): Ctrl+K / ⌘K, the side menu's search entry, the magnifier on the
   Overview (every width). Actions with their shortcuts, every page of the side menu, accounts with balances,
   categories, budgets, tags, piggy banks, subscriptions and rules (loaded once per session through the repositories,
   dropped after any write), transactions through `searchTransactions(query, 1)` (debounced, cached per query, "Show
   all results" → `/transactions?q=`). Diacritics-insensitive ranking with highlights (`paletteLogic.ts`), recent
   items per data source, Hide amounts respected; a modal dialog with a combobox and a grouped listbox
   (`aria-activedescendant`), ↑/↓, Enter, Tab between groups, Esc. Texts in `src/i18n/web/palette.*.json`.
   - `[x]` Search more kinds: recurrences (with the next date), templates (start a new transaction; read from the
     browser on every search), object groups, expense and revenue accounts (no balances).
   - `[x]` Piggy banks and subscriptions open in their own read-only detail (`/piggy-banks/:id`, `/subscriptions/:id`),
     from the palette and from the list on desktop.
6. `[x]` **Keyboard shortcuts:** `N` new transaction, `/` search, `Ctrl+Enter` save, `Esc` close, arrows in lists.
   `useHotkeys` (`src/ui/useHotkeys.ts`, logic in `src/ui/hotkeys.ts`): one window listener (capture phase), the newest
   registration wins, ignored while typing (except form shortcuts) and while a modal dialog that does not contain the
   shortcut's element is open. Also `G` then `P`/`T`/`U`/`R` and `?` (the help, also in the palette and Settings).
   `Esc` and `Ctrl+Enter` are `Screen` features (pane/sheet `Esc` = its X; `onSaveShortcut` in the transaction,
   account, budget, rule, recurrence, piggy bank and subscription editors); arrows in the transaction list/table
   (`src/ui/listKeys.ts`); `/` focuses any `SearchField` or the transaction search.
   - `[x]` Arrows in the other lists (accounts, budgets, categories, tags, groups, rules, recurrences, subscriptions):
     each row's main button is marked `data-row`, `MasterDetail` moves the focus (`LIST_ROW_SELECTOR`).
7. `[x]` **One date picker** in the app's style instead of the browser's `<input type=date>`: `TextField type="date"`
   renders `DateField` (`src/ui/components/DateField.tsx`, logic in `dateFieldLogic.ts`): the date typed in the UI
   language's format (ISO too) or picked from a Material 3 calendar popup (month arrows, year list, Today, the keyboard
   of an ARIA date grid; Esc closes only the calendar).
8. `[x]` **Accessibility leftovers**: a dialog or sheet without a title is named by its first heading (or `label`), the
   category sheet's title is a heading, template menu buttons name their template.
9. `[x]` **HTTPS guidance**: the "stored unencrypted" warnings (onboarding, AI key) expand "Jak zapnout HTTPS"
   (`HttpsHowTo`): why, a Caddyfile and an nginx block for the address the app is open on, the port bound to the proxy only.
10. `[x]` **Accent colour** (Settings → Barva): Lampyris (the Android colours), rose, orange, yellow, green, blue, violet,
    as cards previewing the hue in the current theme; the other hues are generated in OKLCH (`theme.css`, `data-accent`).
11. `[x]` **Language flags**: small SVG flags instead of the names on the sign-in page, and next to the language in
    Settings (flag emoji do not render on Windows).

## Beyond the Android app

- `[x]` **Bulk edits:** select transactions and set category, budget, tags, or delete
  (`FireflyRepository.updateTransactions` / `deleteTransactions`, `src/domain/bulk.ts`): Firefly III v6.7.18 has no
  fitting bulk API (`POST /api/v1/data/bulk/transactions` only moves all transactions of one account to another), so
  one PUT/DELETE per group with per-group results. The table's checkboxes (shift range, all loaded, Esc clears),
  a bulk bar, a confirmation saying what will happen, progress with Stop, and a result listing failed or skipped
  rows with reasons; failed rows stay selected (`src/screens/transactions/BulkActions.tsx`).
- `[x]` **Bank statement import in the browser** (`/import`): KB+ and ČSOB CSV (UTF-8 or Windows-1250), ISO 20022
  camt.053 XML (ČSOB "SEPA XML") and GPC/ABO (verified on one real ČSOB GPC export, extended variant with 076/078), target account by account number/IBAN, duplicates by external id and by amount and
  date ±3 days, similar transactions flagged, transfers between own accounts, category/budget suggestions from
  rules and earlier transactions, write after approval with external_id and notes (like the `/firefly-import-statement`
  skill of the firefly-iii agent).
  - `[~]` Real files (`LAMPYRIS_STATEMENTS=<file or folder> npx vitest run src/screens/import/realStatements.test.ts`,
    prints counts only). 2026-12-18: ČSOB camt.053 ("SEPA XML") and two more ČSOB GPC statements of the owner parse,
    balances and turnovers fit, Czech account check digits 17/17. KB+ and ČSOB CSV are still only on hand-written
    samples.
  - `[~]` ČSOB ids across formats (2026-12-18, the same statement as GPC and XML, 58 items): the ids are NOT the same.
    GPC's id is the 26-character 076 transaction id, XML's `AcctSvcrRef` is a short number; date and amount pair all
    58 items. `AcctSvcrRef` is the end of GPC's document number (075, characters 44–48) in 57 of 58, the last one is
    padded otherwise. Still open: match across formats through that number (an alias id) instead of the manual
    decision a row with the same amount and date and another bank id gets today; CSV not compared yet.
  - `[ ]` Fill in missing data of matched transactions (external_id, book date, foreign amount, bank notes), as the
    skill offers; today a matched row is only skipped. Also `book_date` from the value date is not stored yet.
  - `[ ]` PDF statements read by the AI (`useAiReady()`): left out, the CSV/XML path is exact and a PDF needs its own
    consent and review of the AI's rows.
  - `[x]` Import row in the desktop side navigation.
- `[x]` **Statements from e-mail (IMAP)** (decided with the owner on 2026-12-15): Settings → E-mailové výpisy
  (mailbox: Gmail, Seznam, iCloud or a custom server with TLS/STARTTLS; rules per bank: sender, subject, folder,
  attachment types, ZIP password), Import → "Synchronizovat z e-mailu". The credentials live encrypted in the browser
  and pass through the web server per request (`server/imap.mjs`, `imapflow`); the server needs `IMAP_ENABLED=true`,
  `FIREFLY_URL`, HTTPS and a valid Firefly III token. Processed e-mails get the keyword `$LampyrisImported`
  (optionally \Seen or a move); without keyword support the browser keeps the processed Message-IDs. ZIPs are read in
  the browser (plain, ZipCrypto, WinZip AES). Tests: `npm run test:imap` and `e2e/imap.spec.ts` against GreenMail.
  - `[x]` "Doplnit přes AI" in the review (files and e-mails): categories and budgets for rows without them, from the
    user's own names, empty fields only, with its own consent (`import/AiCategories.tsx`, `data/ai/categorySuggestions.ts`).
  - `[x]` Card payments from the text of the e-mails, per rule: ČSOB with an exact parser (`email/csobCardMail.ts`), other
    banks through the AI with its own consent (`data/ai/mailPayments.ts`; account numbers masked, every amount must be
    in the text). The authorisation time in the notes keeps equal payments apart; a statement of the same sync wins.
  - `[ ]` ČSOB e-mails about refused or cancelled card payments: the wording is not known, such an e-mail is reported.
  - `[ ]` Outlook / Microsoft 365: OAuth 2.0 (XOAUTH2) sign-in; the presets show them as not supported.
  - `[ ]` Check Gmail, Seznam and iCloud with a real mailbox of the owner's choice (only GreenMail is tested): app
    passwords, keyword support (PERMANENTFLAGS), folder names with diacritics.
  - `[ ]` The browser-side fallback for servers without keywords is unit-tested only; GreenMail keeps keywords.
  - `[ ]` PDF statements (see the AI item above).
  - `[ ]` Unattended sync (a schedule on the server) would need the credentials on the server: owner's decision.
- `[x]` **Account reconciliation** against a statement balance (`/accounts/:id/reconcile`, `src/screens/reconcile/`).
  Verified on a throwaway v6.7.18: marks go through PUT `reconciled`; a `reconciliation` transaction needs the account's
  reconciliation account, which the API cannot create (one-sided requests answer 422/500), so without it the correction
  is an ordinary withdrawal or deposit. Whose reconciliation account it is say its transactions, so a renamed account
  is fine. The server counts the account's virtual balance into every balance (code: `Steam`); the reconciliation takes
  it out. What the demo cannot show is tested against a fake server (`e2e/reconcile-server.spec.ts`).
- `[x]` **Budget planning grid** (`/budget-plan`, `src/screens/plan/`): budgets × months, the last three whole months and
  the running one (spent / limit) beside three months to plan, up to a year ahead; one month at a time on a phone. A
  month is filled from the one before or from the average spending (rounded up), the expected income is the average of
  the last three whole months unless the user types another (kept in the browser's settings) and "Zbývá rozdělit" follows
  the typing. Saving lists every change first and writes limit by limit (`setBudgetLimit`); a refused one stays typed
  in. A monthly auto-budget is announced in the empty field and counted (the server's cron keeps a limit that exists);
  a limit with other dates (a year) is shown by its share and cannot be edited there, a monthly one on top would count
  twice. Against a fake server: `e2e/plan-server.spec.ts`.
  - `[ ]` Income expected from recurring transactions instead of the average, if the owner wants.
- `[x]` **Pivot report = "Měsíční srovnání"** (`/monthly`, `src/screens/months/`): categories, budgets, merchants or tags ×
  3, 6 or 12 months with the average and sum (months above the row's average are tinted), or the change against the
  same month a year ago; expenses, income and the rest below; a cell shows its exact amount and leads to its
  transactions; CSV download. The running month and the empty months before the first data are not averaged or
  compared. One insight request per month (two for categories, plus two for income and expenses), kept until a write;
  last year is asked for only when it is shown.
- `[~]` **Export and print:** the financial overview and the reconciliation report as PDF are done (jsPDF, loaded on
  demand; layout kit `src/lib/pdf/`).
  - `[ ]` XLSX.
- `[ ]` **Customisable overview** (choose and order cards).
- `[x]` **Attachments by drag and drop, paste a receipt image (Ctrl+V)** with AI extraction: the whole transaction
  editor and the transaction detail are drop zones (an overlay shows while files are dragged over them); Ctrl+V with
  files on the clipboard attaches them unless a text field has the focus and the clipboard also holds text. The
  editor keeps them as pending attachments and, with the AI ready, offers "Vytěžit" in a snackbar (the attachment's
  own reading, receipt consent first); the detail uploads them one after another
  (`src/screens/receipts/fileDrop.tsx`, `fileIntake.ts`).
- `[x]` **A batch of receipts** (`/receipts`, More → Účtenky and the desktop side menu): drop, pick, paste or share
  (`?shared=1` takes `takeSharedItems()`; a shared text becomes the notes of its files, a text shared alone is shown
  to copy) many photos/PDFs; one row per file with a thumbnail; the AI reads them two at a time after the receipt
  consent (downscaled to 1600 px JPEG, the same as the editor); each row is a withdrawal (date, amount, merchant
  matched to an existing expense account, description, category, budget, own account = settings default or the first
  asset account, items in the notes, warnings), editable in a dialog next to the receipt; duplicates (same amount, date
  ±2 days, similar counterparty; or twice in the batch) are flagged and unselected; "Uložit vybrané" after a
  confirmation creates them one by one with the receipt attached and a result per row, failed rows stay selected.
  Without the AI the rows are filled by hand (`src/screens/receipts/`).
  - `[ ]` Withdrawals only; a deposit (a refund receipt) needs the editor.
  - `[ ]` A receipt in another currency asks for the amount in the account's currency by hand (no rates yet).
- `[x]` **Chat as a side panel** on every page, aware of the current screen (desktop): "Chat s AI" in the side menu,
  the dashboard's sparkle or `C` docks it at the right edge beside the page (open across navigation, kept in the
  browser), the same conversation as `/chat`. Every shown `Screen` registers its title (`src/ui/screenContext.ts`);
  each question carries what is open (`ChatContext.screen`, `chatScreenContext.ts`) as a marked note in the user's
  turn (never the system instruction; the consent and the privacy policy say so), and the empty panel offers
  questions about that screen. Below 1400 px the side menu narrows to the rail while the panel is open.
- `[x]` **PWA:** install, faster start, offline cache for reading, Web Share Target ("Share to Lampyris")
  (`src/pwa/`, `public/sw.js`, `public/manifest*.webmanifest`, `e2e/pwa.spec.ts`). Manifest per UI language
  (`manifest.cs.webmanifest` set by the app), maskable icon (`tools/gen-maskable-icon.mjs`), shortcuts (new
  transaction, import, receipts). A plain-JS service worker precaches the build (the list and version are written by
  `swPrecache()` in `vite.config.ts`), `index.html` network-first, never `/proxy/*`, `/imap/*`, `/config.json`;
  updates wait for "Obnovit". The share target stores files in `lampyris-share` (`src/pwa/sharedInbox.ts`) and opens
  `/receipts?shared=1`. Offline reading is opt-in, done by the app (not the worker), AES-GCM encrypted with HMAC'd
  keys, not while amounts are hidden, without a remembered sign-in or without HTTPS, cleared on sign-out.
  Registration only in a secure context: plain http on a LAN address stays without a worker.
  - `[ ]` The first share right after installing (no active worker yet) reaches the server, which can only open
    `/receipts?shared=1` without the files.
  - `[ ]` Check on a real Android phone over HTTPS (https://local.lampyris.app): install, share sheet entry, maskable
    icon, shortcuts; the e2e tests run in Chromium on http://localhost.
  - `[ ]` Offline writes (a queue with Background Sync) are not done: changes need a connection.
- `[ ]` **Several servers/profiles** in one browser with quick switching.
- `[ ]` **Server-side management missing on Android:** currencies and rates, webhooks, Firefly III preferences.
- `[ ]` **Server-side notifications (optional):** budget and payment checks with Web Push or e-mail. Needs the token on
  the server, which breaks the "token stays in the browser" principle: owner's decision.

## Operations

- `[x]` **Hide "Try the demo"** with an environment variable (`DEMO_ENABLED=false`).
- `[~]` **ČSOB pilot = semi-automatic statement import:** daily "SEPA XML" (camt.053) statements from ČSOB internet
  banking imported in the web app (see [BANK_CONNECTORS.md](BANK_CONNECTORS.md); direct PSD2 needs a ČNB licence).
  Statements sent by e-mail come in through "Statements from e-mail (IMAP)" above.
- `[ ]` **Fio API connector** (Android and web): read-only token per account, free. **Postponed** by the owner
  (2026-12-18).
- `[ ]` **Aggregator** only if one confirms service for Czech residents and ČSOB coverage.
