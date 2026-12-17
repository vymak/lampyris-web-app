# Sladění webové aplikace s Android aplikací

Stav, ze kterého vychází skill `/lampyris-web-app-content-check` (repozitář Android aplikace
`C:\Users\vymet\AndroidStudio\firefly-iii`, https://github.com/vymak/lampyris). Commity jsou z repozitáře Android
aplikace, zkrácené na 12 znaků (`git rev-parse --short=12`; repozitář používá SHA-256). Soubor upravuje skill na konci
každého běhu; ručně jen „Rozhodnutí uživatele“.

## Port

Všechny změny Android aplikace až po tento commit jsou ve webové aplikaci (kromě oddílu „Otevřeno“):

- **Commit:** `f1e7a0ff9eb5` (Release 0.11.0, tag `v0.11.0` při sladění ještě nebyl zveřejněný)
- **Zkontrolováno:** 2026-12-17
- **Verze webové aplikace:** 0.11.0 (`package.json`)

## Texty

`src/i18n/strings.*.json` jsou importované (`tools/import-strings.mjs`) z commitu `f1e7a0ff9eb5`. Soubory
`strings_imap|import|months|plan|receipts|reconcile|report|search.xml` nástroj vynechává (viz „Rozdíly webu“).

## API

REST API v1 ověřené proti Firefly III `v6.7.15` (stejně jako Android aplikace), změny prověřené do v6.7.21.

## Otevřeno

Změny z rozsahu, které se přenesly jen částečně nebo je uživatel odložil:

- (zatím nic)

## Rozhodnutí uživatele

Skill se na tyto věci znovu neptá, dokud se v aplikaci nezmění. Základ je oddíl „Not on the web“ v
`docs/WEB_PORTING_GUIDE.md`.

### Jen Android

- (zatím nic)

### Rozdíly webu

Zjištěno při běhu 2026-12-16; tyhle funkce vznikly nejdřív na webu a Android je převzal:

- Import výpisů a e-mailové výpisy, účtenky, odsouhlasení účtu, přehled v PDF, rychlé hledání (paleta příkazů) a hromadné
  úpravy mají na webu vlastní texty `web_*` (`src/i18n/web/`). Při změně Android textu o chování zkontroluj i je.
- Import a účtenky jsou v „Více“ v oddílu Aplikace (na Androidu v Plánování), export je samostatná obrazovka.
- Plánování rozpočtů a měsíční srovnání (web 0.10.1, Android 0.11.0) mají na webu texty `web_plan_*` a `web_months_*`.
  Výpočty (`planLogic.ts`, `monthlyLogic.ts`) drž stejné jako `BudgetPlanLogic.kt` a `MonthlyLogic.kt`. Na širokém okně
  má web tabulku tří měsíců, Android vždy jeden měsíc. Částka obchodníka nebo štítku vede na Androidu vždy do statistik
  daného měsíce, na webu na mobilu do detailu účtu nebo štítku.
- E-mail čte server webové aplikace (`server/imap.mjs`), Android se připojuje přímo.
- Odsouhlasení má na webu dvě pole pro začátek a konec výpisu, na Androidu jeden výběr období.

### Ostatní

- 2026-12-16: webová a Android aplikace mají společné číslo verze. Přenos vydání Androidu X.Y.Z vychází na webu jako
  X.Y.Z. Vydání jen na webu mezi tím zvýší poslední číslo a další vydání Androidu pak musí být vyšší než obě.

## Historie

- 2026-12-17: `3a6bf7a8678e`..`f1e7a0ff9eb5` (v0.10.0 → 0.11.0): obě nové obrazovky Androidu web už měl (0.10.1). Kritika
  androidí verze našla chyby i tady (tisíce v anglickém poli limitu, hlášení po výpadku spojení, chyba loňských dat),
  opravené v obou. Z Androidu převzaté hledání `has_no_category` a `has_no_budget` v demu. Společné texty a ikony beze
  změny. Verze webu 0.10.1 → 0.11.0.
- 2026-12-16: první běh, `38c18f9284cb`..`3a6bf7a8678e` (v0.9.1 → v0.10.0): funkce z 0.10.0 web už měl (vydání webu 0.2.0 až
  0.9.1), opravy z kritiky odsouhlasení jsou v obou; přeneseny změněné společné texty (export, odhlášení, soukromí AI)
  a pět ikon, přepínač CSV/PDF v exportu je bez ikon jako na Androidu (na mobilu se ořezával popisek), založen tento
  soubor. Verze webu sjednocená s Androidem: 0.9.1 → 0.10.0.
