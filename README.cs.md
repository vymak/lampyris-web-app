# Lampyris web

[English](README.md) | **Čeština**

Webová verze aplikace [Lampyris](https://www.lampyris.app), neoficiálního klienta pro váš vlastní server
[Firefly III](https://firefly-iii.org). Má stejné obrazovky jako aplikace pro Android: přehled s grafy, transakce
(hledání, filtry, rozdělené transakce, cizí měny, přílohy, propojení), účty, rozpočty, kategorie, štítky, skupiny,
pokladničky, pravidelné platby, opakované transakce, pravidla, statistiky, peněžní tok, kalendář výdajů, šablony
a export do CSV. Je česky i anglicky a v motivu Lampyris Dark (světlý motiv je volitelný). Režim **Demo** ukáže
aplikaci na ukázkových datech bez serveru.

Běží jako jeden malý kontejner Dockeru. Stejně jako aplikace pro Android je ověřená proti REST API v1 Firefly III
ve verzi v6.7.15.

Lampyris je neoficiální klient. Není spojena s projektem Firefly III ani s jeho autorem.

## Instalace přes Docker

```bash
git clone <tento repozitář> lampyris-web && cd lampyris-web
docker compose up -d --build
```

Otevřete `http://<server>:8090`, zadejte adresu Firefly III a Personal Access Token, nebo vyzkoušejte demo.

Bez compose:

```bash
docker build -t lampyris-web .
docker run -d --name lampyris-web -p 8090:8080 -e FIREFLY_URL=http://firefly-iii:8080 --read-only lampyris-web
```

### Nastavení

| Proměnná | Výchozí | Význam |
|---|---|---|
| `FIREFLY_URL` | – | Adresa vašeho Firefly III **tak, jak ji vidí kontejner** (např. `http://firefly-iii:8080` ve stejné síti Dockeru). Uživatelé pak zadávají jen token a kontejner nekomunikuje s žádným jiným serverem. **Doporučené, kdykoli je aplikace dostupná z internetu.** |
| `ALLOWED_SERVERS` | jakýkoli | Bez `FIREFLY_URL`: adresy serverů oddělené čárkou, ke kterým se uživatelé smějí připojit. |
| `PORT` | `8080` | Port uvnitř kontejneru. |
| `UPSTREAM_TIMEOUT` | `60` | Kolik sekund čekat na Firefly III. |
| `DEMO_ENABLED` | `true` | `false` skryje „Vyzkoušet demo“ (instalace jen pro skutečná data). |
| `IMAP_ENABLED` | `false` | `true` zapne stahování výpisů z e-mailu (viz níže). Potřebuje `FIREFLY_URL`. |
| `IMAP_ALLOWED_HOSTS` | jakýkoli server, porty 993 a 143 | Poštovní servery oddělené čárkou, ke kterým se kontejner smí připojit: `server` (porty 993 a 143) nebo `server:port`, např. `imap.gmail.com,imap.seznam.cz`. **Doporučené.** |
| `IMAP_REQUIRE_HTTPS` | `true` | Endpointy IMAP přijmou jen požadavky, které přišly přes HTTPS (`X-Forwarded-Proto: https` od reverzní proxy), nebo z kontejneru samotného. `false` jen pro testy. Klient, který dosáhne přímo na port kontejneru, může hlavičku podvrhnout; tím ale jen pošle vlastní heslo k poště přes nešifrované http a stejně potřebuje platný token Firefly III. |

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
- Mimo domácí síť dejte aplikaci za HTTPS (reverzní proxy).

### Připojení k serveru

1. Ve Firefly III otevřete **Možnosti → Profil → Vzdálený přístup a tokeny**.
2. V části **Personal Access Tokens** vytvořte nový token, třeba „Lampyris web“, a zkopírujte ho.
3. V Lampyris zadejte adresu serveru (pokud není nastavené `FIREFLY_URL`) a vložte token. Aplikace spojení
   ověří dřív, než cokoli uloží.

## Jen ve webové verzi

- **Rozložení pro desktop** (od 1100 px): boční menu s popisky, seznamy s detailem vedle sebe (transakce, účty,
  rozpočty, pravidla) a editor transakce v postranním panelu, takže seznam zůstává na očích.
- **Transakce jako tabulka** na desktopu: řazení načtených řádků, úprava kategorie, rozpočtu a štítků přímo v řádku
  a výběr více transakcí s hromadnými akcemi (kategorie, rozpočet, přidat či odebrat štítky, smazat) s výsledkem
  u každé transakce. Firefly III na to nemá hromadné API, proto se upravuje transakce po transakci; pravidla se
  nespouštějí.
- **Import bankovních výpisů** (Více → Import výpisu): CSV z KB+ a ČSOB, ISO 20022 camt.053 („SEPA XML“ z ČSOB)
  a GPC (ABO). Předvybere účet, najde transakce, které už ve Firefly III jsou (podle ID banky, částky a data), pozná
  převody mezi vlastními účty, navrhne kategorii, rozpočet a protistranu z vašich pravidel a dřívějších transakcí
  a zapíše schválené řádky s ID banky, takže druhý import stejného výpisu je najde. Výpis, jehož položky nesedí na
  zůstatky, odmítne i s řádkem a důvodem.
- **Výpisy z e-mailu** (volitelně, viz níže): import si stáhne výpisy, které vám banka posílá e-mailem.

## Výpisy z e-mailu (volitelně)

Pokud vám banka posílá výpisy e-mailem (například denní výpisy „SEPA XML“ nebo GPC z internetového bankovnictví
ČSOB), import si je umí stáhnout ze schránky přes IMAP: **Import výpisu → Synchronizovat z e-mailu**.

1. Na serveru: `IMAP_ENABLED=true` (spolu s `FIREFLY_URL`), ideálně `IMAP_ALLOWED_HOSTS` a aplikace za HTTPS.
2. V **Nastavení → E-mailové výpisy** nastavte schránku: Gmail (`imap.gmail.com`, heslo aplikace), Seznam
   (`imap.seznam.cz`, v nastavení Seznam Emailu musí být povolený IMAP), iCloud (`imap.mail.me.com`, heslo pro
   konkrétní aplikaci) nebo jakýkoli server IMAP s TLS (993) či STARTTLS (143). Outlook a Microsoft 365 potřebují
   OAuth a zatím podporované nejsou. Vyzkoušejte připojení a přidejte pravidlo pro každou banku: odesílatele
   (`*@csob.cz`), volitelně text předmětu, složku, typy příloh (GPC, XML, CSV, TXT) a heslo k chráněným ZIP.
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
pravidla pro transakce bez kategorie a odpoví na otázky o vašich datech v chatu. Na rozdíl od aplikace pro Android
není potřeba žádný nákup. Každá funkce si před prvním odesláním řekne o vlastní souhlas; prohlížeč pak komunikuje
přímo s Google Gemini API (klíč kontejnerem Lampyris neprochází) a chat data jen čte, nikdy je nemění. Klíč je
v prohlížeči uložený šifrovaně stejně jako token Firefly III.

## Co webová verze nemá

Vše, co existuje jen v telefonu: widget, oznámení, platby z oznámení, sdílení do aplikace, aplikaci pro hodinky
a biometrický zámek.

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
`$IMAGE_NAMESPACE/lampyris-web-app` jako `latest` a s verzí i pod jejím tagem. `IMAGE_NAMESPACE` se bere z `.env`
(zkopírujte `.env.example`); jednou se přihlaste přes `docker login gitea.vymak.cz`. Necommitnuté změny skript odmítne,
`DRY_RUN=1` jen sestaví bez odeslání. Před vydáním spusťte end-to-end testy (`tools/e2e-docker.sh`, s `LIVE=1` i proti
testovacímu serveru).

## Licence

[PolyForm Strict License 1.0.0](LICENSE.md), stejně jako aplikace pro Android: zdarma pro nekomerční použití.
