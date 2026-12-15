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

### Jak to funguje a co kde zůstává

- Prohlížeč nemůže volat Firefly III přímo (neposílá hlavičky CORS), proto kontejner aplikaci servíruje a její
  požadavky (`/proxy/api/v1/…`) předává vašemu Firefly III. Token jím jen prochází, kontejner nic neukládá
  ani neloguje.
- Token (a případné vlastní hlavičky pro bránu typu Cloudflare Access) zůstává ve vašem prohlížeči, šifrovaný
  klíčem AES, který prohlížeč drží jako neexportovatelný. Prohlížeč to dovolí jen přes HTTPS (nebo na localhostu):
  otevřená přes prosté http na adrese v síti uloží aplikace token nešifrovaně a upozorní na to. Bez volby „Zapamatovat v tomto zařízení“ vydrží jen do
  zavření karty. Odhlášení ho smaže i s klíčem.
- Nic dalšího se nekontaktuje (písmo i ikony jsou součástí aplikace), kromě Google Gemini API, pokud nastavíte
  volitelnou AI.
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
