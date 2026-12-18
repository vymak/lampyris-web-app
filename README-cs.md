# Lampyris web

**Čeština** | [English](README.md)

Webová verze aplikace [Lampyris](https://www.lampyris.app), neoficiálního klienta pro váš vlastní server
[Firefly III](https://firefly-iii.org). Má stejné obrazovky jako
[aplikace pro Android](https://github.com/vymak/lampyris/blob/main/README.cs.md): přehled s grafy, transakce
(hledání, filtry, rozdělené transakce, cizí měny, přílohy, propojení), účty, rozpočty, kategorie, štítky, skupiny,
pokladničky, pravidelné platby, opakované transakce, pravidla, statistiky, peněžní tok, kalendář výdajů, šablony
a export do CSV. Je česky i anglicky a v motivu Lampyris Dark (světlý motiv je volitelný). Režim **Demo** ukáže
aplikaci na ukázkových datech bez serveru; vyzkoušet si ho můžete online na
**[demo.lampyris.app](https://demo.lampyris.app)**.

Běží jako jeden malý kontejner Dockeru. Stejně jako aplikace pro Android je ověřená proti REST API v1 Firefly III
ve verzi v6.7.15.

Webové stránky projektu: [www.lampyris.app](https://www.lampyris.app) · Aplikace pro Android:
[github.com/vymak/lampyris](https://github.com/vymak/lampyris/blob/main/README.cs.md)

Lampyris je neoficiální klient. Není spojena s projektem Firefly III ani s jeho autorem.

## Instalace přes Docker

```bash
git clone <tento repozitář> lampyris-web && cd lampyris-web
docker compose up -d --build
```

Nejdřív kontejneru řekněte, se kterým Firefly III smí mluvit: v `docker-compose.yml` nastavte `FIREFLY_URL` (viz
Nastavení). Do té doby funguje jen demo. Pak otevřete `http://<server>:8090` a zadejte Personal Access Token, nebo
vyzkoušejte demo.

Bez compose:

```bash
docker build -t lampyris-web .
docker run -d --name lampyris-web -p 8090:8080 -e FIREFLY_URL=http://firefly-iii:8080 --read-only lampyris-web
```

### Nastavení

| Proměnná | Výchozí | Význam |
|---|---|---|
| `FIREFLY_URL` | – | Adresa vašeho Firefly III **tak, jak ji vidí kontejner** (např. `http://firefly-iii:8080` ve stejné síti Dockeru). Uživatelé pak zadávají jen token a kontejner nekomunikuje s žádným jiným serverem. **Doporučené, kdykoli je aplikace dostupná z internetu.** |
| `ALLOWED_SERVERS` | – | Bez `FIREFLY_URL`: adresy serverů oddělené čárkou, ke kterým se uživatelé smějí připojit (jednu z nich zadají v aplikaci). |
| `ALLOW_ANY_SERVER` | `false` | `true` dovolí uživatelům zadat jakoukoli adresu (kromě link-local adres typu `169.254.169.254`). Jen pro instalaci, na kterou se nedá dostat zvenku: kdo se dostane k aplikaci, může kontejner přimět posílat požadavky na kterýkoli server, na který kontejner dosáhne, tedy i do vaší místní sítě. Bez žádné z těchto tří proměnných se aplikace nepřipojí k žádnému serveru. |
| `PORT` | `8080` | Port uvnitř kontejneru. |
| `UPSTREAM_TIMEOUT` | `60` | Kolik sekund čekat na Firefly III. |
| `DEMO_ENABLED` | `true` | `false` skryje „Vyzkoušet demo“ (instalace jen pro skutečná data). |
| `DEMO_ONLY` | `false` | `true` udělá veřejné demo: „Vyzkoušet demo“ je nahoře a přihlašovací formulář zůstane vidět, ale zakázaný, s poznámkou, že jde o demo. Kontejner se pak nepřipojí k žádnému Firefly III a nečte poštu, ať je v `FIREFLY_URL`, `ALLOWED_SERVERS`, `ALLOW_ANY_SERVER` nebo `IMAP_ENABLED` cokoli. |
| `IMAP_ENABLED` | `false` | `true` zapne stahování výpisů z e-mailu (viz níže). Potřebuje `FIREFLY_URL`. |
| `IMAP_ALLOWED_HOSTS` | jakýkoli veřejný server, porty 993 a 143 | Poštovní servery oddělené čárkou, ke kterým se kontejner smí připojit: `server` (porty 993 a 143) nebo `server:port`, např. `imap.gmail.com,imap.seznam.cz`. **Doporučené.** Bez něj kontejner odmítne IP adresy i jména, která se přeloží na adresu v místní síti, loopback nebo link-local, a připojí se na adresu, kterou ověřil. Poštovní server ve vlastní síti je potřeba uvést tady. |
| `IMAP_REQUIRE_HTTPS` | `true` | Endpointy IMAP přijmou jen požadavky, které přišly přes HTTPS (`X-Forwarded-Proto: https` nebo `Forwarded: proto=https` od důvěryhodné reverzní proxy, viz `TRUST_PROXY`), nebo z kontejneru samotného. `false` jen pro testy. |
| `TRUST_PROXY` | privátní sítě | Kdo smí kontejneru říct, že požadavek přišel přes HTTPS: ve výchozím stavu klienti z loopbacku a privátních sítí (proxy na stejném stroji nebo v síti Dockeru); seznam adres nebo rozsahů CIDR proxy oddělených čárkou (např. `172.18.0.5`), aby platila jen ona; `false` pro nikoho. Platí hodnota, kterou připojila proxy, ne ta, kterou poslal klient. |

### Jak to funguje a co kde zůstává

- Prohlížeč nemůže volat Firefly III přímo (neposílá hlavičky CORS), proto kontejner aplikaci servíruje a její
  požadavky (`/proxy/api/v1/…`) předává vašemu Firefly III. Token jím jen prochází, kontejner nic neukládá
  ani neloguje.
- Token (a případné vlastní hlavičky pro bránu typu Cloudflare Access) zůstává ve vašem prohlížeči, šifrovaný
  klíčem AES, který prohlížeč drží jako neexportovatelný. Prohlížeč to dovolí jen přes HTTPS (nebo na localhostu):
  otevřená přes prosté http na adrese v síti uloží aplikace token nešifrovaně a upozorní na to. Bez volby „Zapamatovat v tomto zařízení“ vydrží jen do
  zavření karty. Odhlášení ho smaže i s klíčem.
- Nic dalšího se nekontaktuje (písmo i ikony jsou součástí aplikace), kromě Google Gemini API, pokud nastavíte
  volitelnou AI, a vašeho poštovního serveru, pokud zapnete volitelné výpisy z e-mailu (níže).
- Mimo domácí síť dejte aplikaci za HTTPS (reverzní proxy). Upozornění na přihlašovací stránce rozbalí **Jak zapnout
  HTTPS** s Caddyfilem a blokem pro nginx pro adresu, na které aplikaci máte otevřenou. Ve zkratce s
  [Caddy](https://caddyserver.com), který si certifikát získá sám:

  ```
  lampyris.example.com {
    reverse_proxy 127.0.0.1:8090
  }
  ```

  Port kontejneru zpřístupněte jen proxy (`"127.0.0.1:8090:8080"` v `docker-compose.yml`) a z jiné proxy posílejte
  `X-Forwarded-Proto: https`.

### Připojení k serveru

1. Ve Firefly III otevřete **Možnosti → Profil → Vzdálený přístup a tokeny**.
2. V části **Personal Access Tokens** vytvořte nový token, třeba „Lampyris web“, a zkopírujte ho.
3. V Lampyris zadejte adresu serveru (pokud není nastavené `FIREFLY_URL`) a vložte token. Aplikace spojení
   ověří dřív, než cokoli uloží. U adresy `http://` mimo místní síť se zeptá ještě jednou: token i data by mezi
   tímto kontejnerem a vaším serverem šly nešifrovaně.

## Jen ve webové verzi

- **Rozložení pro desktop** (od 1100 px): boční menu s popisky, seznamy s detailem vedle sebe (transakce, účty,
  rozpočty, pravidla, pokladničky, pravidelné platby …) a editor transakce v postranním panelu, takže seznam zůstává
  na očích.
- **Chat s AI vedle každé stránky** (desktop, s nastavenou AI): „Chat s AI“ v bočním menu, jiskra na Přehledu nebo
  `C` připne chat k pravému okraji, kde zůstane i při přecházení mezi stránkami (pod 1400 px se boční menu
  mezitím zúží na lištu). S každou otázkou se jako poznámka aplikace odešle i to, co máte otevřené (název obrazovky,
  otevřený detail, filtry seznamu), takže „tento účet“ nebo „tento rozpočet“ znamená ten na obrazovce, a prázdný
  panel nabízí otázky k ní.
- **Vlastní výběr data**: datum se píše ve formátu vašeho jazyka (`18. 12. 2026`, `Dec 18, 2026`, i `2026-12-18`)
  nebo vybírá z kalendáře (šipky měsíců, seznam let, Dnes, ovládání šipkami), v každém prohlížeči stejně.
- **Barva** (Nastavení → Barva): barvy Lampyris nebo růžová, oranžová, žlutá, zelená, modrá či fialová, ve světlém
  i tmavém motivu.
- **Transakce jako tabulka** na desktopu: řazení (Firefly III transakce řadit neumí, proto „Seřadit všechny“ nejdřív
  načte zbývající stránky, nejvýš 2 000 transakcí), úprava kategorie, rozpočtu a štítků přímo v řádku
  a výběr více transakcí s hromadnými akcemi (kategorie, rozpočet, přidat či odebrat štítky, smazat) s výsledkem
  u každé transakce. Firefly III na to nemá hromadné API, proto se upravuje transakce po transakci; pravidla se
  nespouštějí.
- **Rychlé hledání** (Ctrl+K nebo ⌘K, pole Hledat v bočním menu, lupa na Přehledu na všech velikostech obrazovky):
  jedno pole pro akce (nový výdaj, příjem či převod, import výpisu, účtenky, synchronizace z e-mailu, nastavení,
  odhlášení, skrytí částek, motiv), všechny stránky bočního menu, účty se zůstatky, kategorie, rozpočty, štítky,
  pokladničky, pravidelné platby, opakované transakce, šablony, skupiny, pravidla, obchodníky a plátce a transakce přes vyhledávání Firefly III (jeho syntaxe jako
  `category:Potraviny amount_more:100` funguje tak, jak ji napíšete; „Zobrazit všechny výsledky“ otevře seznam
  transakcí). Na diakritice nezáleží, s prázdným polem ukáže nedávné položky a respektuje skryté částky.
- **Klávesové zkratky**: `/` hledat v seznamu, `N` nová transakce, `C` chat s AI vedle stránky, `G` a pak `P`/`T`/`U`/`R` Přehled, Transakce,
  Účty, Rozpočty, `Esc` zavře dialog, panel s detailem nebo editor, `Ctrl+Enter` uloží editor, `↑`/`↓` a `Enter`
  v každém seznamu, `?` je vypíše všechny (i v Nastavení). Při psaní do pole (kromě `Ctrl+Enter` a `Esc`) ani
  s otevřeným dialogem nedělají nic.
- **Import bankovních výpisů** (Více → Import výpisu): CSV z KB+ a ČSOB, ISO 20022 camt.053 („SEPA XML“ z ČSOB)
  a GPC (ABO). Předvybere účet, najde transakce, které už ve Firefly III jsou (podle ID banky, částky a data), pozná
  převody mezi vlastními účty, navrhne kategorii, rozpočet a protistranu z vašich pravidel a dřívějších transakcí
  a zapíše schválené řádky s ID banky, takže druhý import stejného výpisu je najde. Výpis, jehož položky nesedí na
  zůstatky, odmítne i s řádkem a důvodem.
- **Plánování rozpočtů** (Rozpočty → ikona kalendáře, nebo boční menu): limity na další měsíce v jedné tabulce vedle
  toho, co stály poslední měsíce. Měsíc vyplníte zkopírováním předchozího nebo podle průměru útrat a průběžně vidíte,
  kolik zbývá rozdělit z očekávaného příjmu (průměr posledních tří celých měsíců, nebo vlastní částka). Před zápisem do
  Firefly III se ukáže seznam změn k potvrzení.
- **Měsíční srovnání** (Více → Měsíční srovnání): kategorie, rozpočty, obchodníci nebo štítky po měsících s průměrem
  a součtem, nebo jako změna proti stejnému měsíci před rokem. Z částky se dostanete na její transakce a tabulku
  stáhnete jako CSV.
- **Odsouhlasení účtu s výpisem** (detail účtu → Odsouhlasit s výpisem, nebo po importu): zadáte období a zůstatky
  z výpisu, odškrtáte transakce a aplikace průběžně počítá rozdíl a poradí, která transakce ho vysvětluje. Virtuální
  zůstatek účtu nepočítá, protože na výpisu není. Po potvrzení označí transakce ve Firefly III jako odsouhlasené, zbylý rozdíl umí vyrovnat opravnou transakcí a výsledek uloží jako
  **protokol v PDF**. Opravnou transakci, která se nepočítá do příjmů ani výdajů, dovolí Firefly III přes API až poté,
  co ji u účtu jednou vytvoříte v jeho webu; do té doby aplikace nabídne běžný výdaj nebo příjem.
- **Přehled financí v PDF** (Export → Přehled): příjmy a výdaje, srovnání s předchozím obdobím, kategorie, obchodníci,
  rozpočty, zůstatky účtů a volitelně všechny transakce. PDF vzniká v prohlížeči a nikam se neodesílá.
- **Výpisy z e-mailu** (volitelně, viz níže): import si stáhne výpisy, které vám banka posílá e-mailem; importovat
  jde všechny najednou, nebo každý zvlášť.
- **Účtenky přetažením nebo přes Ctrl+V**: obrázek nebo PDF přetažený kamkoli na editor transakce nebo na detail
  transakce, případně vložený snímek obrazovky či zkopírovaný obrázek, se přidá jako příloha (v textovém poli vloží
  Ctrl+V dál text). S nastavenou AI nabídne editor hned **Vytěžit**.
- **Dávka účtenek** (Více → Účtenky): přetáhněte, vyberte, vložte nebo nasdílejte víc fotek a PDF najednou. Z každé
  vznikne řádek s náhledem; AI je čte po dvou (po souhlasu s odesíláním účtenek) a navrhne výdaj (datum, částku,
  obchod, popis, kategorii, výchozí účet, položky do poznámky a svá upozornění). Každý řádek jde upravit vedle jeho
  účtenky, **Uložit vybrané** pak vytvoří výdaje jeden po druhém s účtenkou jako přílohou a výsledkem u každého řádku;
  neuložené řádky zůstanou. Když platba už ve Firefly III je (stejná částka a měna, do 2 dnů po účtence, podobná protistrana),
  účtenka se **přiloží k ní** a doplní se jen prázdná kategorie a rozpočet; nejistou shodu (jiná protistrana, platba
  před datem účtenky nebo zaúčtování do 7 dnů) musíte potvrdit a vždy jde zvolit novou transakci. Účtenka, která je v seznamu dvakrát, se
  označí a nevybere. Bez AI se řádky vyplní ručně. Účtenka v jiné měně si
  nechá součet jako částku v cizí měně a požádá o částku v měně účtu.
- **Instalovatelná aplikace (PWA)**, viz níže: vlastní okno a ikona, spuštění bez připojení, „Sdílet do Lampyris“.

## Instalace jako aplikace (PWA)

Přes HTTPS (nebo na localhostu) jde webovou verzi nainstalovat jako aplikaci: v Chrome a Edge (Android i desktop)
**Nastavení → Webová aplikace → Nainstalovat aplikaci** (jednou to nabídne i přehled), v Safari na iPhonu a iPadu
**Sdílet → Přidat na plochu**. Přes prosté http na adrese v síti prohlížeče nic z toho nedovolí; aplikace pak funguje
jako dřív.

- **Spustí se bez připojení a rychleji**: service worker si drží soubory aplikace (asi 2,5 MB na verzi). Samotná
  stránka se vždy načte nejdřív ze serveru, takže nové vydání se použije při dalším spuštění; otevřené okno ukáže
  „Je k dispozici nová verze · Obnovit“. Vaše data v této mezipaměti nejsou: proxy k Firefly III (`/proxy/*`),
  synchronizace e-mailu (`/imap/*`) i `/config.json` jdou vždy po síti.
- **Sdílet do Lampyris** (Android): fotky a PDF sdílené z galerie, souborů nebo jiné aplikace se objeví na obrazovce
  účtenek nainstalované aplikace (sdílený text se přidá do jejich poznámky; text sdílený samostatně se tam ukáže ke
  zkopírování). Sdílené soubory přečte AI až po klepnutí na Vytěžit, nikdy sama. Čekají v prohlížeči (IndexedDB) a po dni se zahodí, pokud se nepoužijí. Limity: 20 souborů po nejvýš
  20 MB na jedno sdílení (limit příloh); větší soubor nebo soubor nad 20 se nepřevezme a obrazovka účtenek dostane
  poznámku s jeho názvem. Úplně první sdílení hned po instalaci se může ztratit, pokud service worker ještě neběží
  (server pak jen otevře obrazovku účtenek; soubory nikdy neukládá). Sdílení do aplikace umí Chrome na Androidu (a
  ChromeOS); Safari ani prohlížeče na desktopu ho nenabízejí.
- **Offline čtení** (volitelné, **Nastavení → Webová aplikace → Offline čtení**, ve výchozím stavu vypnuté):
  naposledy načtené odpovědi Firefly III se uloží v prohlížeči, šifrované neexportovatelným klíčem (jako token), aby
  šly obrazovky prohlížet bez připojení; banner řekne, z jaké doby data jsou. Ukládají se jen těla odpovědí, nikdy
  token. Nic se neukládá se skrytými částkami, bez HTTPS ani když přihlášení není zapamatované v zařízení.
  Odhlášení nebo vypnutí vše smaže (odhlášení ho zároveň vypne). Změny potřebují připojení; offline aplikace místo
  chyby serveru napíše „Jste offline“.
- Server posílá `/sw.js` a manifesty s `Cache-Control: no-cache`; za reverzní proxy je déle necachujte.
  `POST /share-target` musí dojít do kontejneru (s běžným proxy hostem dojde).

## Výpisy z e-mailu (volitelně)

Pokud vám banka posílá výpisy e-mailem (například denní výpisy „SEPA XML“ nebo GPC z internetového bankovnictví
ČSOB), import si je umí stáhnout ze schránky přes IMAP: **Import výpisu → Synchronizovat z e-mailu**.

1. Na serveru: `IMAP_ENABLED=true` (spolu s `FIREFLY_URL`), ideálně `IMAP_ALLOWED_HOSTS` a aplikace za HTTPS.
2. V **Nastavení → E-mailové výpisy** nastavte schránku: Gmail (`imap.gmail.com`, heslo aplikace), Seznam
   (`imap.seznam.cz`, v nastavení Seznam Emailu musí být povolený IMAP), iCloud (`imap.mail.me.com`, heslo pro
   konkrétní aplikaci) nebo jakýkoli server IMAP s TLS (993) či STARTTLS (143). Outlook a Microsoft 365 potřebují
   OAuth a zatím podporované nejsou. Vyzkoušejte připojení a přidejte pravidlo pro každou banku: odesílatele
   (`*@csob.cz`), volitelně text předmětu, složku, typy příloh (GPC, XML, CSV, TXT) a heslo k chráněným ZIP.
   Pravidlo umí číst i **platby kartou z textu e-mailu**: u ČSOB („Moje info - Platba kartou“, i víc plateb v jednom
   e-mailu) přímo v prohlížeči bez AI, u jiné banky přes Google Gemini API (vlastní klíč a zvláštní souhlas; čísla
   účtů se předem skryjí). Jde o autorizace: když platba později přijde ve výpisu, import ji pozná podle částky a
   data; jinou zaúčtovanou částku (cizí měna, spropitné) nebo zrušenou platbu zkontrolujte sami.
3. **Synchronizovat z e-mailu** najde dosud nezpracované e-maily podle pravidel, rozbalí přílohy ZIP (bez hesla,
   ZipCrypto i WinZip AES s heslem z pravidla) a ukáže kontrolu každého výpisu, seskupenou po e-mailech; soubor,
   který nejde přečíst, ukáže svou chybu a ostatní neblokuje. Po importu dostane e-mail, jehož všechny řádky jsou ve
   Firefly III, příznak IMAP `$LampyrisImported` (volitelně se i označí jako přečtený nebo přesune do složky), takže
   ho příští synchronizace přeskočí; e-maily s chybou nebo vynechanými řádky zůstávají na příště. Server bez
   vlastních příznaků zvládne aplikace tak, že si zpracované e-maily pamatuje v prohlížeči (a řekne to).

Co kde zůstává: adresa schránky, uživatel a pravidla jsou uložené v prohlížeči, heslo k e-mailu a hesla k ZIP
šifrovaně stejně jako token Firefly III. Prohlížeč je posílá s každou synchronizací jen tomuto kontejneru, který se
přihlásí k vašemu poštovnímu serveru, udělá práci a údaje zapomene (neukládá je ani neloguje). Kontejner tyto
požadavky přijme jen přes HTTPS a jen s tokenem, který vaše `FIREFLY_URL` přijme, takže znalost adresy aplikace
nestačí k jejímu zneužití jako poštovního klienta. Bez zabezpečeného kontextu (prosté http na adrese v síti)
aplikace funkci vůbec nenabídne. Výpisy v PDF se nečtou.

## Umělá inteligence (volitelně)

S vlastním klíčem z [Google AI Studio](https://aistudio.google.com/app/apikey) (**Nastavení → Umělá inteligence**)
webová verze přečte účtenku nebo fakturu (fotku i PDF), zapíše transakci z napsané nebo nadiktované věty, navrhne
pravidla pro transakce bez kategorie, doplní chybějící kategorie a rozpočty v kontrole importu a odpoví na otázky o vašich datech v chatu. Na rozdíl od aplikace pro Android
není potřeba žádný nákup. Každá funkce si před prvním odesláním řekne o vlastní souhlas; prohlížeč pak komunikuje
přímo s Google Gemini API (klíč kontejnerem Lampyris neprochází) a chat data jen čte, nikdy je nemění. Klíč je
v prohlížeči uložený šifrovaně stejně jako token Firefly III.

## Co webová verze nemá

Vše, co existuje jen v telefonu: widget, oznámení, platby z oznámení, aplikaci pro hodinky a biometrický zámek.
Sdílení do aplikace funguje jen v nainstalované aplikaci (PWA, Chrome na Androidu), viz výše.

## Vývoj

Node 24.

```bash
npm install
npm run dev:server   # proxy server na :8080 (terminál 1)
npm run dev          # Vite na :5173 (terminál 2)
npm test             # vitest
npm run test:imap    # endpointy IMAP proti GreenMail v Dockeru (tools/greenmail-certs.sh vytvoří testovací CA)
npm run typecheck
npm run build        # dist/, servíruje `npm start`
npm run strings      # znovu převzít texty z řetězců aplikace pro Android
```

- [docs/WEB_PORTING_GUIDE.md](docs/WEB_PORTING_GUIDE.md): struktura, komponenty a konvence.
- Texty pocházejí z aplikace pro Android (`tools/import-strings.mjs` → `src/i18n/strings.*.json`), texty jen pro web
  jsou v `src/i18n/web*.json`.
- Ikony jsou Material Icons z aplikace pro Android (`tools/icons.txt` → `node tools/gen-icons.mjs`).

## Vydání

`bin/release.sh [verze]` sestaví produkční image (včetně typové kontroly a unit testů) a odešle ho do
`<namespace>/lampyris-web-app` jako `latest` a s verzí i pod jejím tagem. `IMAGE_NAMESPACE` se bere z `.env`
(zkopírujte `.env.example`) a může obsahovat víc registrů oddělených mezerou (`gitea.vymak.cz/vymak ghcr.io/vymak`);
image se sestaví jednou a odešle do každého. Do každého se jednou přihlaste přes `docker login <registr>`; pro ghcr.io
token s oprávněním `write:packages`, například `gh auth token | docker login ghcr.io -u <uživatel> --password-stdin`.
Když přihlášení chybí, skript skončí ještě před sestavením. Necommitnuté změny odmítne, `DRY_RUN=1` jen sestaví bez
odeslání. Před vydáním spusťte end-to-end testy (`tools/e2e-docker.sh`, s `LIVE=1` i proti
testovacímu serveru).

## Licence

[PolyForm Strict License 1.0.0](LICENSE.md), stejně jako aplikace pro Android: zdarma pro nekomerční použití.

## Podpora

Lampyris je zdarma a bez reklam. Pokud vám šetří čas a chcete podpořit další vývoj, můžete mi koupit kávu na
[Ko-fi](https://ko-fi.com/vymak) nebo [Buy Me a Coffee](https://buymeacoffee.com/vymetalikl5), případně použít
tlačítko **Sponsor** nahoře v tomto repozitáři.

[![Podpořte mě na Ko-fi](https://img.shields.io/badge/Ko--fi-podpo%C5%99it-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/vymak)
[![Kupte mi kávu](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-podpo%C5%99it-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/vymetalikl5)
