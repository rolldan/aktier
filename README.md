# Nordiska Aktierekommendationer, Börsmeddelanden, Säsongsmönster & Portfölj (`rolldan/aktier`)

En komplett svensk webbapplikation för nordiska aktierekommendationer, riktkurser från 10 ledande analyshus, historiskt 10-års säsongsmönster, börsmeddelanden, bevakningslista och portföljanalys enligt **15 %- och 30 %-reglerna**.

- **Live-webbsida (GitHub Pages):** [https://rolldan.github.io/aktier/](https://rolldan.github.io/aktier/)
- **Källkod:** [https://github.com/rolldan/aktier](https://github.com/rolldan/aktier)

---

## Funktioner & Flikar

1. **Rekommendationer & Riktkurser:** Översikt över svenska och nordiska aktier (`.ST`, `.CO`, `.OL`, `.HE`) med aktuella riktkurser, uppsida och rekommendationer (`KÖP`, `BEHÅLL`, `SÄLJ`) från **10 nordiska analyshus och banker** (DNB Carnegie, SEB, Nordea, Handelsbanken, Pareto Securities, ABG Sundal Collier, Danske Bank, SB1 Markets, Arctic Securities och Fearnley Securities).
2. **Bevakningslista (`Bevaka`):** Klicka på `☆ Bevaka` på valfri aktie eller lägg till egna tickers (`.ST`, `.OL`, `.CO`, `.HE`) för att följa kurs, riktkurser och säsongsmönster.
3. **Säsongsmönster (Historiskt):** 10-års månadshistorik (`Jan`–`Dec`) från Yahoo Finance med snittavkastning per månad, andel positiva år (`win rate`) samt bästa och svagaste sammanhängande 3-månadersperiod.
4. **Börsmeddelanden:** Automatisk inhämtning av börsmeddelanden från Stockholmsbörsen (Nasdaq Stockholm / MFN / Cision) och Oslo Börs NewsWeb (insynshandel, delårsrapporter, flaggningsmeddelanden och order).
5. **Redigera aktielista & CSV-import:** Portföljen **startar tom (0 SEK)**. Lägg in dina aktier manuellt eller ladda upp en CSV-fil från Avanza, Nordnet eller egen kalkylfil.
6. **Portföljförslag & Dagligt värde:** Beräknar portföljens marknadsvärde i **SEK**, orealiserad avkastning, exponering mot **15 %-regeln** (max 15 % i en enskild aktie) och **30 %-regeln** (max 30 % i en enskild sektor), samt konkreta ombalanseringsförslag.
7. **Modellportföljer & Finansnyheter:** Nordiska modellportföljer och timvis uppdaterat RSS-nyhetsflöde om riktkursändringar.

---

## Förväntat CSV-format vid portföljimport

Under fliken **Redigera aktielista & CSV-import** kan du ladda upp en `.csv`-, `.tsv`- eller `.txt`-fil (eller klicka på **Ladda ner exempel-CSV** direkt på sidan).

CSV-tolken känner automatiskt igen **semikolon (`;`)**, **komma (`,`)** och **tabb (`\t`)** som avgränsare samt svenska decimaltal med kommatecken (t.ex. `288,50`).

### 1. Avanza / Nordnet-liknande CSV-export (med kolumnrubriker)
Följande kolumnnamn (skiftlägesokänsligt) stöds automatiskt:

| Fält | Kolumnnamn som stöds automatiskt | Beskrivning |
| :--- | :--- | :--- |
| **Ticker / Kortnamn** | `Kortnamn`, `Ticker`, `Symbol`, `Värdepapper`, `Namn`, `Bolag`, `Aktie`, `Instrument` | T.ex. `INVE-B.ST`, `INVE B`, `VOLV-B.ST`, `Investor` eller `NOVO-B.CO` |
| **ISIN (valfritt)** | `ISIN`, `ISIN-kod`, `ISINkod` | 12-teckens ISIN-kod, t.ex. `SE0015811963` (matchas automatiskt mot aktiedatabasen) |
| **Antal aktier** | `Antal`, `Antal aktier`, `Volym`, `Innehav`, `Shares`, `Qty` | Antal ägda aktier (`> 0`), t.ex. `140` |
| **GAV / Inköpskurs** | `GAV`, `Inköpskurs`, `Snittkurs`, `Anskaffningskurs`, `Genomsnittlig anskaffningskurs`, `Kostpris` | Genomsnittlig inköpskurs per aktie i aktiens handelsvaluta, t.ex. `288,50` |
| **Senaste kurs (valfritt)** | `Kurs`, `Senast`, `Senaste kurs`, `Aktuell kurs`, `Marknadskurs`, `Price` | Används om aktien inte redan har en livekurs i databasen |
| **Valuta (valfritt)** | `Valuta`, `Currency`, `Handelsvaluta`, `Instrumentvaluta` | `SEK`, `NOK`, `DKK` eller `EUR` (räknas automatiskt om till `SEK`) |
| **Sektor (valfritt)** | `Sektor`, `Bransch`, `Sector` | T.ex. `Industri`, `Investmentbolag`, `Bank & Finans`, `Hälsovård / Läkemedel` |

#### Exempel på CSV med kolumnrubriker (semikolonavgränsad):
```csv
Kortnamn;Värdepapper;ISIN;Antal;GAV;Valuta;Sektor
INVE-B.ST;Investor AB (ser. B);SE0015811963;140;288,50;SEK;Investmentbolag
VOLV-B.ST;AB Volvo (ser. B);SE0000115446;130;274,00;SEK;Industri
ATCO-A.ST;Atlas Copco AB (ser. A);SE0017486889;190;166,50;SEK;Industri
AZN.ST;AstraZeneca PLC;GB0009895292;22;1690,00;SEK;Hälsovård / Läkemedel
SAAB-B.ST;Saab AB (ser. B);SE0021921269;145;226,00;SEK;Försvar & Säkerhet
NOVO-B.CO;Novo Nordisk A/S (B);DK0062498333;35;760,00;DKK;Hälsovård / Läkemedel
KOG.OL;Kongsberg Gruppen ASA;NO0003043309;90;265,00;NOK;Försvar & Maritim teknologi
```

### 2. Enkel generisk CSV (med eller utan rubrikrad)
Du kan även ladda upp eller klistra in en enkel fil med ordningen `ticker,antal,gav` (och valfritt `kurs,valuta,sektor`):

```csv
ticker,antal,gav,valuta,sektor
INVE-B.ST,140,288.50,SEK,Investmentbolag
VOLV-B.ST,130,274.00,SEK,Industri
SAAB-B.ST,145,226.00,SEK,Försvar & Säkerhet
```

---

## Automatisk timvis uppdatering & GitHub Pages

GitHub Actions-arbetsflödet `.github/workflows/update-recommendations.yml` kör `python scripts/fetch_recommendations.py` **varje timme** (`5 * * * *`) samt vid varje push till `main` och publicerar sidan till GitHub Pages.

Om GitHub Pages inte redan är aktiverat i repo-inställningarna:
1. Gå till **Settings → Pages** i [`rolldan/aktier`](https://github.com/rolldan/aktier/settings/pages).
2. Under **Build and deployment → Source**, välj **GitHub Actions**.
