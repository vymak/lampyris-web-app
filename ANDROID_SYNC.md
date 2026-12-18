# Sladění webové aplikace s Android aplikací

Stav, ze kterého vychází skill `/lampyris-web-app-content-check` (repozitář Android aplikace
`C:\Users\vymet\AndroidStudio\firefly-iii`, https://github.com/vymak/lampyris). Commity jsou z repozitáře Android
aplikace, zkrácené na 12 znaků (`git rev-parse --short=12`; repozitář používá SHA-256). Soubor upravuje skill na konci
každého běhu; ručně jen „Rozhodnutí uživatele“.

## Port

Všechny změny Android aplikace až po tento commit jsou ve webové aplikaci (kromě oddílu „Otevřeno“):

- **Commit:** `42cea18e6a1d` (Release 0.12.1, tag `v0.12.1` je na GitHubu, release s APK při sladění ještě nebyl vytvořený)
- **Zkontrolováno:** 2026-12-17
- **Verze webové aplikace:** 0.12.4 (`package.json`; 0.12.2 až 0.12.4 jsou vydání jen webu, Android je na 0.12.1)

## Texty

`src/i18n/strings.*.json` jsou importované (`tools/import-strings.mjs`) z commitu `c50120b19a5d`. Nástroj řadí klíče
podle jazyka prostředí: na stroji s českým prostředím ho spouštěj s `LC_ALL=en_US.UTF-8`, jinak přeskládá celý soubor. Soubory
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

- 2026-12-17 (0.12.0): prodleva zámku aplikace, skrytí částek v oznámeních při zámku a ověření zařízením před otevřením
  uložených vlastních hlaviček patří k zámku aplikace a oznámením, které web nemá. Texty `settings_app_lock_delay*`
  a ikona `Timer` jsou naimportované jen kvůli shodě s aplikací.
- 2026-12-17 (0.12.0): blokování SVG, XML a certifikátů v prohlížeči příloh je na Androidu seznam zakázaných typů; web má
  od začátku seznam povolených (`inlineViewMime`), ostatní se stahuje.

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
- Potvrzení před připojením přes `http://` mimo místní síť (0.12.0) se na webu neptá u adresy pevně dané instalací
  (`FIREFLY_URL`): tu zvolil provozovatel a uživatel jinou zadat nemůže (`src/screens/onboarding/cleartext.ts`).
- Odsouhlasení má na webu dvě pole pro začátek a konec výpisu, na Androidu jeden výběr období.

### Ostatní

- 2026-12-16: webová a Android aplikace mají společné číslo verze. Přenos vydání Androidu X.Y.Z vychází na webu jako
  X.Y.Z. Vydání jen na webu mezi tím zvýší poslední číslo a další vydání Androidu pak musí být vyšší než obě.

## Historie

- 2026-12-18: vydání jen webu 0.12.4 (Android beze změny, `42cea18e6a1d`): `DEMO_ONLY` pro veřejné demo
  (demo.lampyris.app) se zakázaným přihlášením, odkazy na Android, Ko-fi a demo v README. Android nic z toho
  nepotřebuje; příští vydání Androidu musí být vyšší než 0.12.4.
- 2026-12-18: vydání jen webu 0.12.3 (Android beze změny, `42cea18e6a1d`): IMAP proxy odmítá interní adresy
  a HTTPS z přeposlaných hlaviček věří jen proxy z `TRUST_PROXY` (WEB-03); image vychází i do ghcr.io. Android to
  nepotřebuje (IMAP čte přímo z telefonu); příští vydání Androidu musí být vyšší než 0.12.3.
- 2026-12-18: vydání jen webu 0.12.2 (Android beze změny, `42cea18e6a1d`): chat s AI jako boční panel, vlastní výběr
  data, barva v Nastavení, vlaječky jazyků, detail pokladničky a pravidelné platby, řazení přes všechny stránky
  a další položky roadmapy pro velké obrazovky. Nic z toho Android nemá; příští vydání Androidu musí být vyšší než
  0.12.2.
- 2026-12-17: `c50120b19a5d`..`42cea18e6a1d` (0.12.0 → 0.12.1): oprava ověření zařízením v Nastavení Androidu (každé
  potvrzení provádělo akci toho posledního). Jen Android, web ověření zařízením nemá. Texty, ikony ani kód webu se
  nemění; verze webu 0.12.0 → 0.12.1 kvůli společnému číslu.
- 2026-12-17: `f1e7a0ff9eb5`..`c50120b19a5d` (0.11.0 → 0.12.0, vydání po bezpečnostním auditu): maskování čísel účtů před AI
  a jednoprůchodové čtení HTML e-mailů a XML výpisů vznikly v obou aplikacích zároveň (web `3dd71c3`, `31308d3`, stejné
  testovací texty). Přeneseno potvrzení u `http://` mimo místní síť do onboardingu, sedm nových společných textů a ikona
  `Timer`. Zámek, oznámení a ověření před hlavičkami jsou jen pro Android. Verze webu 0.11.0 → 0.12.0. Neověřeno e2e
  testy ani pohledem v prohlížeči (na stroji nebyl Docker ani prohlížeč).
- 2026-12-17: `3a6bf7a8678e`..`f1e7a0ff9eb5` (v0.10.0 → 0.11.0): obě nové obrazovky Androidu web už měl (0.10.1). Kritika
  androidí verze našla chyby i tady (tisíce v anglickém poli limitu, hlášení po výpadku spojení, chyba loňských dat),
  opravené v obou. Z Androidu převzaté hledání `has_no_category` a `has_no_budget` v demu. Společné texty a ikony beze
  změny. Verze webu 0.10.1 → 0.11.0.
- 2026-12-16: první běh, `38c18f9284cb`..`3a6bf7a8678e` (v0.9.1 → v0.10.0): funkce z 0.10.0 web už měl (vydání webu 0.2.0 až
  0.9.1), opravy z kritiky odsouhlasení jsou v obou; přeneseny změněné společné texty (export, odhlášení, soukromí AI)
  a pět ikon, přepínač CSV/PDF v exportu je bez ikon jako na Androidu (na mobilu se ořezával popisek), založen tento
  soubor. Verze webu sjednocená s Androidem: 0.9.1 → 0.10.0.
