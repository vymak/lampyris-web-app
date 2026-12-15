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
   - `[ ]` Sorting across all pages, not only the loaded rows (check first whether the Firefly III API can sort
     transactions).
3. `[x]` **A labelled side menu instead of "More".** Every section one click away on desktop.
4. `[x]` **The editor in a side panel** over the list on desktop, so the context stays.
5. `[ ]` **Quick search (Ctrl+K)** across transactions, accounts, categories, tags and actions ("new transfer").
6. `[ ]` **Keyboard shortcuts:** `N` new transaction, `/` search, `Ctrl+Enter` save, `Esc` close, arrows in lists.
7. `[ ]` **One date picker** in the app's style instead of the browser's `<input type=date>`.
8. `[ ]` **Accessibility leftovers** from the e2e tests: dialogs without an accessible name (category, tag, piggy bank
   amount, AI key, budget limit), template menu buttons without the template's name.
9. `[ ]` **HTTPS guidance**: link the "stored unencrypted" warning to a how-to (reverse proxy).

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
  - `[ ]` camt.053 and the KB+/ČSOB CSV checked only on hand-written samples: verify on real files
    (`LAMPYRIS_STATEMENTS=<file or folder> npx vitest run src/screens/import/realStatements.test.ts`, prints counts only).
  - `[ ]` Whether ČSOB uses the same transaction id in CSV, SEPA XML and GPC: until known, a row whose amount and date
    match a transaction with ANOTHER bank id is flagged for a manual decision instead of being matched.
  - `[ ]` Fill in missing data of matched transactions (external_id, book date, foreign amount, bank notes), as the
    skill offers; today a matched row is only skipped. Also `book_date` from the value date is not stored yet.
  - `[ ]` PDF statements read by the AI (`useAiReady()`): left out, the CSV/XML path is exact and a PDF needs its own
    consent and review of the AI's rows.
  - `[ ]` Import row in the desktop side navigation (today only in "Více").
- `[x]` **Statements from e-mail (IMAP)** (decided with the owner on 2026-12-15): Settings → E-mailové výpisy
  (mailbox: Gmail, Seznam, iCloud or a custom server with TLS/STARTTLS; rules per bank: sender, subject, folder,
  attachment types, ZIP password), Import → "Synchronizovat z e-mailu". The credentials live encrypted in the browser
  and pass through the web server per request (`server/imap.mjs`, `imapflow`); the server needs `IMAP_ENABLED=true`,
  `FIREFLY_URL`, HTTPS and a valid Firefly III token. Processed e-mails get the keyword `$LampyrisImported`
  (optionally \Seen or a move); without keyword support the browser keeps the processed Message-IDs. ZIPs are read in
  the browser (plain, ZipCrypto, WinZip AES). Tests: `npm run test:imap` and `e2e/imap.spec.ts` against GreenMail.
  - `[ ]` Outlook / Microsoft 365: OAuth 2.0 (XOAUTH2) sign-in; the presets show them as not supported.
  - `[ ]` Check Gmail, Seznam and iCloud with a real mailbox of the owner's choice (only GreenMail is tested): app
    passwords, keyword support (PERMANENTFLAGS), folder names with diacritics.
  - `[ ]` The browser-side fallback for servers without keywords is unit-tested only; GreenMail keeps keywords.
  - `[ ]` PDF statements (see the AI item above).
  - `[ ]` Unattended sync (a schedule on the server) would need the credentials on the server: owner's decision.
- `[ ]` **Account reconciliation** against a statement balance (check the Firefly III API first).
- `[ ]` **Budget planning grid:** months × budgets, edit limits at once, copy from last month.
- `[ ]` **Pivot report** categories × months, year-over-year, averages.
- `[ ]` **Export and print:** XLSX/PDF, print styles for a monthly report.
- `[ ]` **Customisable overview** (choose and order cards).
- `[ ]` **Attachments by drag and drop, paste a receipt image (Ctrl+V)** with AI extraction.
- `[ ]` **A batch of receipts:** many photos/PDFs at once, AI prepares transactions for approval.
- `[ ]` **Chat as a side panel** on every page, aware of the current screen.
- `[ ]` **PWA:** install, faster start, offline cache for reading, Web Share Target ("Share to Lampyris").
- `[ ]` **Several servers/profiles** in one browser with quick switching.
- `[ ]` **Server-side management missing on Android:** currencies and rates, webhooks, Firefly III preferences.
- `[ ]` **Server-side notifications (optional):** budget and payment checks with Web Push or e-mail. Needs the token on
  the server, which breaks the "token stays in the browser" principle: owner's decision.

## Operations

- `[x]` **Hide "Try the demo"** with an environment variable (`DEMO_ENABLED=false`).
- `[~]` **ČSOB pilot = semi-automatic statement import:** daily "SEPA XML" (camt.053) statements from ČSOB internet
  banking imported in the web app (see [BANK_CONNECTORS.md](BANK_CONNECTORS.md); direct PSD2 needs a ČNB licence).
  Statements sent by e-mail come in through "Statements from e-mail (IMAP)" above.
- `[ ]` **Fio API connector** (Android and web): read-only token per account, free.
- `[ ]` **Aggregator** only if one confirms service for Czech residents and ČSOB coverage.
