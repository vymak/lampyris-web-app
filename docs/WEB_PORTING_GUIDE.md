# Lampyris web: porting guide

The web app is a port of the Android app Lampyris (Kotlin, Jetpack Compose) to React + TypeScript. **The Android app
is the source of truth** for behaviour, texts, layout and colours. The goal is the same interface: a user of the
Android app should find every screen, card, button and text at the same place.

Android repository (Windows): `C:\Users\vymet\AndroidStudio\firefly-iii`, from WSL `/mnt/c/Users/vymet/AndroidStudio/firefly-iii`.
- Screens: `app/src/main/java/cz/vymak/lampyris/ui/<feature>/` (Screen, ViewModel, UiState, sections)
- Texts: `app/src/main/res/values/strings_<feature>.xml` (English) and `values-cs/` (Czech)
- Docs: `docs/ARCHITECTURE.md` (screen contracts, conventions), `docs/UI_KIT.md`, `docs/API_NOTES.md`
- Screenshots of the Android app (Czech, demo data, dark theme): `/home/vymak/project/lampyris/source/screens/cs/*.png`
  (Windows: `\\wsl.localhost\ubuntu-24.04\home\vymak\project\lampyris\source\screens\cs\`) — look at them.

Web app: `/home/vymak/project/app-lampyris` (Windows: `\\wsl.localhost\ubuntu-24.04\home\vymak\project\app-lampyris`).

## Stack
React 19, react-router 8 (`useNavigate`, `useParams`, `useSearchParams`, `Link`), TypeScript (strict), Vite, big.js for
amounts. No UI library: own components in `src/ui`. No other npm packages in the browser. The browser libraries are
devDependencies (Vite bundles them); the only runtime dependency is `imapflow` for the server's e-mail statement sync
(`server/imap.mjs`), so the image installs nothing else.

## Layers (read these files before writing a screen)
| Android | Web |
|---|---|
| `domain/model/*`, `FireflyRepository`, `ManagementRepository`, `ExtrasRepository`, `AttachmentRepository` | `src/domain/models.ts`, `src/domain/repository.ts` (`DataSource` = `{ firefly, management, extras, attachments, changes }`) |
| `TransactionGroup` properties, `mergePage`, `signedAmount`, `counterpartyText` | `src/domain/transactions.ts` |
| `ui/common/Period` | `src/domain/period.ts` |
| `FireflyException` | `src/domain/errors.ts` (`FireflyError`, `kind`) |
| `ui/format/*` | `src/format/money.ts`, `date.ts`, `amountExpression.ts` |
| `R.string.x`, `pluralStringResource`, `AppTexts.pick` | `t('x', ...args)`, `tp('x', count, ...args)`, `pick(cs, en)` from `src/i18n/i18n.ts` |
| ViewModel + LoadState + ChangeGate | `useLoad(source => ..., deps)` and `usePagedTransactions(...)` from `src/app/data.tsx` (reload after every write automatically) |
| `LocalAppContainer.current.repository` | `useData()` from `src/app/data.tsx` |
| `ui/navigation/Routes.kt` | `src/app/paths.ts` (`paths.transaction(id)` …), routes in `src/app/routes.tsx` |
| `ui/theme` | CSS custom properties in `src/theme/theme.css`, component classes in `src/theme/components.css` |
| `ui/components/*` | `src/ui/components/*` (see below), icons `src/ui/Icon.tsx` |
| `ui/charts/*` | `src/ui/charts/Charts.tsx` (`LineChart`, `BarChart`, `DonutChart`, `ChartLegend`, `Sparkline`, `CHART_PALETTE`), `Progress.tsx` (`BudgetProgressBar`, `ProgressRing`, `budgetProgressColor`), `chartMath.ts` |
| Settings (DataStore) | `src/data/settings.ts` (`useSettings()`, `updateSettings()`) |

## Components (src/ui/components)
- `Screen` — the screen with its top app bar: `title`, `subtitle`, `onBack` (arrow) or `onClose` (X of editors),
  `actions` (IconButtons, `OverflowMenu`), `fab`, `wide`. Every screen renders exactly one `Screen`.
- `Buttons`: `Button` (variant filled | tonal | outlined | text | danger | danger-text, `icon`, `busy`), `IconButton`
  (`icon`, `label` required), `Fab` (the amber "Přidat" FAB, `to` or `onClick`).
- `Cards`: `Card` (`onClick`, `padding`), `HeroCard`, `StatCard`, `CircleIcon`, `SectionHeader` (title + "Vše ›"),
  `InfoBanner` (tone info | success | warning | error), `Badge`, `SplitBadge`.
- `Money`: `MoneyText` (`type` = transaction type colours and sign, `colorBySign`, `showPlusSign`), `MoneyOf`,
  `MoneyList`, `useMoneyString()`, `colorForType`, `containerForType`. Hide amounts is handled inside.
- `States`: `LoadingState` (`skeleton`), `SkeletonList`, `Skeleton`, `ErrorState` (`error`, `onRetry`), `EmptyState`.
- `errors.ts`: `errorMessage(e)`, `errorTitle(e)`, `errorIcon(e)`.
- `TransactionList`: `TransactionListItem`, `TransactionTypeIcon`, `DayHeader`, `DayGroupedTransactions`.
- `Fields`: `TextField` (`leadingIcon`, `suffix`, `trailing`, `error`, `supportingText`, `labelBackground` = the colour
  behind the field, e.g. `var(--surface-container)` inside a card), `TextArea`, `SelectField`, `AutocompleteField`,
  `Switch`, `SwitchRow`, `Chip`, `SegmentedButtons`, `SearchField`.
- `Dialogs`: `Dialog`, `ConfirmDialog` (`destructive`, `busy`), `BottomSheet`, `OverflowMenu`. Like on Android, dialogs
  never close themselves: keep an `open` state and clear it in `onDismiss`/`onConfirm`.
- `Snackbar`: `useSnackbar().show(text, { actionLabel, onAction })`.
- `PeriodSelector` (`value`, `onChange`), `DateRangeDialog`.
- `labels.ts`: `transactionTypeLabel`, `transactionTypeIcon`, `accountTypeLabel`, `accountListTypeLabel`,
  `accountRoleLabel`, `liabilityTypeLabel`, `accountSubtitle`, `repeatFrequencyLabel`, `accountIcon`, `accountIconOf`,
  `maskedAccountNumber`.
- CSS helpers: `stack`, `row`, `grow`, `gap-8|12|16|24`, `grid-2`, `mt-8|16|24`, `ellipsis`, type scale classes
  (`title-medium`, `body-medium`, `label-medium`, `amount-hero|large|medium|list|small`…), colour classes
  (`on-surface-variant`, `c-income`, `c-expense`…), `lp-list` + `lp-list-item` for list rows.

## Desktop layout (web only, ≥ 1100 px)
Below 600 px a phone (bottom bar), 600–1099 px a tablet (rail): both exactly like the Android app. From 1100 px
(`useIsDesktop()` in `src/ui/useMediaQuery.ts`, the same breakpoint in `components.css`):
- `AppShell` shows a labelled navigation drawer (the 4 destinations, the More page's sections, chat with AI, "Přidat
  transakci") instead of the rail. Its pages need no back arrow (`Screen` hides `onBack` there). The router matches
  every URL to the shell (`path: '*'`), which renders `shellRoutes` with `useRoutes`.
- Transactions, accounts, budgets, rules, categories, tags, object groups, piggy banks, subscriptions and recurrences
  are layout routes: `MasterDetail` (`src/ui/components/MasterDetail.tsx`) renders the list and, beside it, the child
  route (detail, editor) in a pane with its own scrolling, or an empty state. Narrower, the child replaces the list as
  before. A list reads its URL filters with `useMasterSearchParams()` (they stay while a detail is open), highlights
  its row with `useSelectedDetail()` (`aria-current="true"`; cards get a primary outline).
- **The rule for every list of objects (new screens follow it):** on desktop every detail and every editor of an object
  opens in the pane beside its list and closes with the pane's X (and Esc), "Nový …" included. Never a separate page,
  never a modal. Each one has a route under the list (`/<list>/new`, `/<list>/:id`, `/<list>/:id/edit`) and a
  `paths.*` helper, so the URL shows what the pane holds.
  - An editor that is a bottom sheet or a dialog on Android (category, tag, group rename) keeps it on phones and
    tablets; on desktop the list or detail navigates to its route instead (`useMasterDetail()?.split`), whose screen
    renders the same form (one form hook + fields component, two presentations: `CategoryEditorSheet` /
    `CategoryEditorScreen`, `TagEditorSheet` / `TagEditorScreen`, `GroupRenameDialog` / `GroupEditScreen`).
  - A list without a detail on Android (piggy banks, subscriptions): selecting an item opens its editor (or a read-only
    detail, if it has one) in the pane; the card's own actions keep working.
  - Quick one-value actions stay dialogs on every size: delete confirmations, piggy bank add/withdraw, the budget limit
    quick edit, rule group create/rename.
  - Leaving goes through `usePaneExit()`: `close(fallback)` (X, Esc: back to the detail it came from, else the pane
    clears), `saved(detailPath | null, fallback)` (the saved object's detail, or the pane clears when it has none),
    `deleted(fallback)` (the pane clears). Open an editor from a detail with `{ state: { fromDetail: true } }`.
    Narrower, all of them go back as before.
  - Editors keep unsaved changes safe with `useEditorGuard` (`src/screens/accounts/editorNavigation.ts`): a click on
    another row asks "Zahodit změny?"; call `allowLeave()` before leaving after a save or delete. Key the editor by
    its id (`<Editor key={id ?? 'new'} />`) so picking another row starts a new form.
  - The empty pane says calmly what will appear there (`web_layout_select_*` in `src/i18n/web/layout.*.json`).
- The transaction editor opened from another screen is a modal side sheet over it (`AppShell`); from the transaction
  list it opens in the pane.
- The transaction list is a table on desktop (`TransactionTable`, `MasterDetail wideMaster`): with nothing open it
  takes the whole width (no empty pane), beside a detail it is narrower and leaves out columns
  (`tableLogic.visibleColumns`). Inline edits and bulk actions go through `updateTransactions` /
  `deleteTransactions`; texts in `src/i18n/web/table.*.json`.
- `Screen` adapts to its frame (`useScreenFrame()`): in a pane or sheet the top bar sticks inside it and the FAB sits
  at its bottom. Never read `window.scrollY` or set `document.title` in a screen: use `useScrolledPast(px)` and
  `useDocumentTitle(title)` from `Screen.tsx`. `Fab desktopHidden` hides a new-transaction FAB that the drawer's
  button replaces.
- Keyboard (`src/screens/palette`, `src/ui/useHotkeys.ts`): Ctrl+K opens the command palette (`openPalette()` from
  `paletteStore.ts`). An editor passes `Screen onSaveShortcut={canSave ? save : undefined}` for Ctrl+Enter; a pane
  or sheet closes on Esc by itself (its X). A list search built on `SearchField` gets `/` for free. Register other
  shortcuts with `useHotkeys([...])`, never with a raw `keydown` listener.

- Lists: mark each row's main button (the one that opens it) with `data-row`; `MasterDetail` then moves the focus
  between rows with ↑/↓. The transaction table has its own handler.
- The AI chat side panel (`src/screens/chat/ChatPanel.tsx`) docks at the right edge (`.lp-shell.chat-open`); fixed
  elements of a page (a FAB outside a list column) must not assume the full window width. A screen tells the chat
  what it shows through its `Screen` `title` and `subtitle` (plain strings); nothing else is needed.
- Dates: `TextField type="date"` is the app's own `DateField` (typed in the UI language or picked from a calendar);
  never a raw `<input type="date">`.
- Colours: use the theme's custom properties only. Besides light and dark, `html[data-accent]` swaps the primary
  colours and tints the surfaces (Settings → Barva), so no hard-coded teal.

Icons: `<Icon icon="ReceiptLong" />` = `Icons.Rounded.ReceiptLong`, `"Outlined.Dashboard"` = `Icons.Outlined.Dashboard`.
All icons the Android app uses are available (the type `IconName` lists them). Do not edit `tools/icons.txt`.

## Conventions
- One folder per feature: `src/screens/<feature>/`. The screen file is the default export named in
  `src/app/routes.tsx`; put helpers, sections, dialogs and pure logic (with `*.test.ts` vitest tests) next to it.
  Do not edit files outside your folders unless your brief says so. Need a shared component that is missing? Build
  it in your folder and mention it in your report.
- Texts: reuse the Android keys (`t('dashboard_title')`). A text the web needs and Android does not have goes into
  `src/i18n/web/<feature>.en.json` and `<feature>.cs.json` (flat object, keys prefixed `web_<feature>_`, both
  languages, same placeholders). Never hard-code UI text.
- Amounts are `Big`; format only with `src/format/money.ts` or `MoneyText`. Number only for chart geometry
  (`toChartNumber`).
- Dates: `LocalDate` strings and helpers from `src/lib/dates.ts`; display only via `src/format/date.ts`.
- Navigation: `const navigate = useNavigate()`; `navigate(paths.x(...))`; back = `navigate(-1)`. Detail screens
  read ids with `useParams()`.
- Errors: catch, show `errorMessage(e)` (snackbar or `ErrorState`/`InfoBanner`). Writes are never retried automatically.
  Deletes and irreversible actions always go through `ConfirmDialog` like on Android.
- Layout: the content column is max 760 px (`Screen wide` = 1180 px). Lists use `lp-list` with `lp-list-item` rows
  (or `Card`s as the Android screen does). On wide screens a dashboard may use 2 columns, but keep the Android order.
- Accessibility: every `IconButton` has a `label`; amounts never colour-only (sign or icon too).

## AI
The AI features are on the web without any purchase: a key and a model unlock them (`src/domain/ai.ts`, `src/app/ai.ts`
`useAiReady()`, implementation in `src/data/ai`). Every feature keeps its own consent as on Android.

## PWA (web only)
Installable app in `src/pwa/`: manifests `public/manifest*.webmanifest` (shortcuts instead of launcher shortcuts,
`share_target` instead of Android sharing), service worker `public/sw.js` (plain JS; never caches `/proxy/*`), shared
files in `sharedInbox.ts` (`takeSharedItems()` on `/receipts?shared=1`), opt-in offline reading
(`offlineCache.ts`, hooked into `ApiClient.getText`), the offline banner in the shell, install and update UI
(`PwaUi.tsx`). Texts in `src/i18n/web/pwa.*.json`.

## Not on the web (leave out, no dead buttons)
- Android-only: home screen widget, Quick Settings tile, payments from notifications, notifications and their settings, the watch, app lock (biometrics), local network permission.
- The editor's camera: on the web, attachments come from a file picker (`<input type="file">`, images and PDF).

## Verify
From WSL in the web folder (`source ~/.nvm/nvm.sh` first):
- `npx tsc -p . --noEmit` — zero errors in your files (others are working in parallel; ignore their errors).
- `npx vitest run src/screens/<feature>` — your tests pass.
From Git Bash: `MSYS_NO_PATHCONV=1 wsl -d ubuntu-24.04 --cd /home/vymak/project/app-lampyris -- bash -lc "source ~/.nvm/nvm.sh && ..."`.
Do not start dev servers or browsers; the lead checks the screens visually at the end.
