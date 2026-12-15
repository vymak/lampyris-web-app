# Bank connectors for Czech banks (research, 2026-12-15)

Question: can Lampyris (Android and web) download transactions from Czech banks automatically, with a pilot on ČSOB?
Sources were opened on 2026-12-15; "unverified" marks what could not be confirmed in a primary source.

## Summary

- **Direct PSD2 access to ČSOB is not possible for a private developer in production.** Account information
  (AIS) needs a ČNB licence as an account information service provider (§ 43 of the Czech Payment Services Act) with
  liability insurance, and an eIDAS QWAC certificate. ČSOB's developer portal (developers.csob.cz) returned 404 when
  checked; a sandbox may exist (sources disagree). ČSOB retired its old PSD2 endpoints on 2 Jan 2026 (third party).
- **Aggregators do not help a Czech resident today:** GoCardless Bank Account Data (ex-Nordigen) has new sign-ups
  disabled; Enable Banking states it does not serve payment service users residing in the Czech Republic; the free
  Salt Edge access for Firefly III users ended on 31 Oct 2025; Tink, Plaid, Lunch Flow and Finbricks are B2B or do not
  confirm Czech/ČSOB coverage (unverified).
- **Firefly III Data Importer** (2.3.12) imports CSV and CAMT.053 files and can be automated (`/autoimport`, an import
  directory, a cron container), but none of its providers gives a Czech private person access to ČSOB.
- **ČSOB personal internet banking** produces electronic statements (PDF, TXT, SEPA XML, GPC) daily, weekly or
  monthly. "SEPA XML" is most likely ISO 20022 camt.053 (unverified on a real sample). Business-only: ČSOB Business
  Connector / CEB API (not for personal accounts).
- **Fio banka** offers a free personal API: a 64-character read-only token per account, valid up to 180 days (with
  optional automatic renewal), data older than 90 days must be unlocked in internet banking, at most one request per
  30 s, formats JSON/XML/CSV/GPC/OFX/MT940.

## Recommendation

1. **ČSOB pilot = semi-automatic statement import.** Set up a daily "SEPA XML" statement in ČSOB internet banking,
   check on a sample that it is camt.053, and import it in Lampyris web (CSV + CAMT.053 import, duplicates found by
   `external_id`) or with the Data Importer. Legal, free, no bank tokens, no consent renewal; one manual step (download)
   and a delay until the statement is generated.
2. **Fio as the first real connector** (Android and web): the user creates a read-only token in Fio internet banking;
   the app calls the Fio API directly (Android: token in the Keystore; web: in the browser like the Firefly token, or
   as a server secret if imports should run unattended). Respect the 30 s rate limit and the 90-day window.
3. **Aggregator integration** only if a provider confirms service for Czech residents and ČSOB coverage in writing
   (e.g. ask Enable Banking or Lunch Flow); expect consent renewal every 180 days and data passing through a third
   party (privacy policy).
4. **Direct PSD2 to ČSOB**: at most a sandbox prototype; production needs a licence.

## Sources

Firefly III Data Importer releases and `config/importer.php`; Firefly III docs (third-party providers, GoCardless, file
import, automated import, Salt Edge); bankaccountdata.gocardless.com/new-signups-disabled; enablebanking.com (terms,
linked accounts, CZ market page, changelog April 2026); finAPI TPP registration docs; banksnipe.com/banks/csob;
pixelbrothers.cz (ČSOB old API endpoints 2026); csob.cz (Business Connector, CEB); online.csob.cz help (electronic
statements); podpora.domsys.cz (automatic import from ČSOB); cnb.cz methodology M2022-01; fio.cz (API bankovnictví,
API_Bankovnictvi.pdf v1.9 of 16 Oct 2025); lunchflow.app; finbricks.com; plaid.com/docs/institutions.
Not reachable: developers.csob.cz (404), docs.firefly-iii.org (403), apiportal.cz, developers.cnb.cz.
