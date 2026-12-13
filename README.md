# Obec Ruskov – web a občiansky portál

Moderný web obce s úradnou tabuľou, transparentnosťou, občianskymi kontami, administráciou, kamerami, sčítaním dopravy a automatickými zálohami.
**Žiadne externé závislosti.** Stačí Node.js 22.5+ (`node:http`, `node:sqlite`, `node:crypto`). Nič netreba inštalovať cez npm, takže je menej balíkov, ktoré by sa dali zneužiť.

## Spustenie na localhoste

### 1. Nainštalujte Node.js (stačí raz)

Stiahnite verziu **LTS** z [nodejs.org](https://nodejs.org) a nainštalujte ju. Web potrebuje **Node.js 22.5 alebo novší**. Overíte to v termináli:

```bash
node --version
```

Netreba nič ďalšie: žiadne `npm install`, databázový server ani Docker.

### 2. Otvorte terminál v priečinku projektu

- **Windows:** otvorte priečinok `ruskov` v Prieskumníkovi, do adresného riadku napíšte `cmd` a stlačte Enter.
- **Mac:** pravým tlačidlom na priečinok → *Nový terminál v priečinku*.
- **Linux / VS Code:** `cd cesta/k/ruskov` alebo *Terminal → New Terminal* v otvorenom projekte.

### 3. Spustite web

```bash
npm start            # alebo: node server.js
npm run dev          # pri úpravách kódu: server sa sám reštartuje po uložení súboru
```

V termináli sa objaví `Obec Ruskov beží na http://localhost:3000`. Otvorte v prehliadači **http://localhost:3000**.

Terminál nechajte otvorený, jeho zatvorením sa web vypne. Zastavíte ho klávesmi **Ctrl+C**. Dáta zostávajú v priečinku `data/` a po ďalšom spustení sú tam znova.

### 4. Prihláste sa ako administrátor

1. Pri **úplne prvom spustení** vypíše terminál e-mail `admin@ruskov.local` a vygenerované heslo. **Zobrazí sa iba raz**, hneď si ho zapíšte.
   Vlastné heslo si môžete nastaviť vopred v súbore `.env` (`cp .env.example .env`, potom `ADMIN_PASSWORD=...`). Platí iba pri prvom spustení s prázdnou databázou.
2. Na http://localhost:3000/prihlasenie zadajte e-mail a heslo.
3. Pri prvom prihlásení vás web presmeruje na **nastavenie dvojfaktorového overenia (2FA)**. Pridajte odtlačok prsta alebo Face ID, prípadne naskenujte QR kód aplikáciou Google či Microsoft Authenticator.
4. Uložte si **záložné kódy**, ktoré sa potom zobrazia.

**Zabudnuté heslo administrátora** obnovíte bez straty dát. Zastavte web a spustite:

```bash
npm run reset-admin                                   # nové náhodné heslo pre admin@ruskov.local
node scripts/reset-admin.js email@obec.sk "NoveHeslo" # iný admin alebo vlastné heslo
```

Skript zároveň zruší 2FA administrátora, ktoré si potom nastavíte znova.

### 5. Ukážkové účty

Vytvoria sa pri `SEED_DEMO=1`, čo je predvolené. Všetky majú heslo `Zamestnanec-2026!`.

| Rola | E-mail | 2FA pri prvom prihlásení |
|---|---|---|
| Zamestnanec – matrika | `matrika@ruskov.local` | nie |
| Zamestnanec – stavebný úrad | `stavebny@ruskov.local` | nie |
| Zamestnanec – dane | `dane@ruskov.local` | nie |
| Zamestnanec – majetok | `majetok@ruskov.local` | nie |
| Starosta | `starosta@ruskov.local` | áno, povinné |
| Poslanci | `poslanec1@ruskov.local`, `poslanec2@ruskov.local` | áno, povinné |

Občana si vytvoríte sami cez **Registráciu** na stránke Prihlásenie. Ukážkové dokumenty, sumy a dopravné dáta sú vymyslené.

### 6. Stránky

| Stránka | Adresa |
|---|---|
| Úvod | http://localhost:3000/ |
| Objednanie na úrad | http://localhost:3000/objednat |
| Podať a sledovať podnet (bez prihlásenia) | http://localhost:3000/podnet |
| Prihlásenie a registrácia | http://localhost:3000/prihlasenie |
| Konto občana (termíny, upozornenia, GDPR) | http://localhost:3000/ucet |
| Zabezpečenie (2FA, odtlačok prsta) | http://localhost:3000/zabezpecenie |
| Administrácia a pracovisko zamestnanca | http://localhost:3000/admin |
| Zastupiteľstvo (starosta, poslanci) | http://localhost:3000/zastupitelstvo |
| Ochrana osobných údajov | http://localhost:3000/ochrana-udajov |

### 7. Užitočné príkazy

| Príkaz | Čo robí |
|---|---|
| `npm start` | spustí web |
| `npm run dev` | spustí web a reštartuje ho pri zmene kódu |
| `npm test` | spustí automatické testy (šifrovanie push správ, 2FA, objednávanie, pozvánky, podnety, pokusy o zmazanie záznamov) |
| `npm run backup` | vytvorí zálohu hneď |
| `npm run restore` | zobrazí zálohy; `npm run restore -- <ID>` obnoví zálohu (web musí byť zastavený) |
| `npm run reset-admin` | nové heslo administrátora bez straty dát |
| `npm run reset` | **zmaže všetky dáta vrátane záloh** a pri ďalšom štarte vytvorí ukážkové dáta |

### 8. Keď niečo nejde

| Problém | Riešenie |
|---|---|
| Chyba s `node:sqlite` alebo `loadEnvFile` | starý Node.js, nainštalujte LTS 22.5+ |
| `EADDRINUSE` – port 3000 je obsadený | Windows: `set PORT=3001 && npm start`; Mac/Linux: `PORT=3001 npm start`; potom http://localhost:3001 |
| „Príliš veľa pokusov“ pri prihlásení | počkajte 15 minút alebo reštartujte web (limit je v pamäti servera) |
| Odtlačok prsta nefunguje | funguje iba na `http://localhost` alebo cez HTTPS; z iného zariadenia v sieti potrebujete HTTPS |
| Push upozornenia neprichádzajú | server potrebuje prístup na internet; na iPhone najprv *Zdieľať → Pridať na plochu* |
| Web z mobilu v tej istej sieti | v `.env` nastavte `HOST=0.0.0.0` a otvorte `http://IP-POCITACA:3000`; odtlačok a push tam bez HTTPS nefungujú |

## Dokumentácia

Solution design digitalizácie obce (fázy, architektúra, legislatíva, roadmapa, otvorené otázky a body na dorobenie) je v priečinku **`docs/`** ako PDF aj Word.

## Štruktúra

```
AGENTS.md            pravidlá pre AI agentov (role, schvaľovanie, testy, dokumentácia)
server.js            HTTP server, router, celé API
lib/config.js        konfigurácia (.env)
lib/db.js            SQLite schéma, migrácie, ukážkové dáta
lib/security.js      heslá (scrypt), rate-limit, bezpečnostné hlavičky, validácia
lib/backup.js        zálohy 3-2-1, manifest SHA-256, šifrovanie, rotácia GFS
scripts/restore.js   obnova zo zálohy
docs/                solution design (PDF, DOCX)
public/              frontend (HTML/CSS/JS bez frameworku, bez CDN)
data/                databáza, dokumenty, zálohy (NEcommitovať)
```

## Role

| Rola | Môže |
|---|---|
| `citizen` (občan) | objednať sa na úrad a zrušiť termín, vidieť dokumenty pre občanov, meniť heslo, exportovať a vymazať svoje údaje |
| `deputy` (poslanec) | priestor Zastupiteľstvo: diskusie, materiály, zasadnutia a potvrdzovanie účasti. **Povinné 2FA.** |
| `mayor` (starosta) | ako poslanec, a navyše zvoláva zasadnutia a moderuje témy (pripnutie, uzavretie). **Povinné 2FA.** |
| `employee` (zamestnanec) | **iba na svojom oddelení:** kalendár objednávok, telefonické objednávky, služby (úkony s dĺžkou vybavenia), pracovný čas a neprítomnosť |
| `editor` (redaktor) | navyše zverejňovať a sťahovať dokumenty a aktuality |
| `admin` | navyše spravovať používateľov a role, kamery, tokeny zariadení, zálohy, audit a nastavenia |

Rolu, oddelenie a pozíciu nastavuje admin v časti *Používatelia a role*. Zamestnanec bez oddelenia nemôže vytvárať služby. Zmena roly alebo zablokovanie používateľa ho okamžite odhlási.

## Oddelenia a objednávanie (v štýle Reservio)

Oddelenia **Matrika**, **Stavebný úrad** a **Správa daní a majetku** sa vytvoria automaticky. Na úvodnej stránke majú vlastnú sekciu s agendou, ľuďmi a službami.

**Občan sa môže objednať tromi spôsobmi** (`/objednat`):
1. **Podľa služby:** oddelenie → úkon → kto (alebo „ktokoľvek“) → deň → čas → potvrdenie.
2. **Podľa termínu:** vyberie deň a vidí všetky služby s voľnými časmi.
3. **Ku konkrétnej osobe:** úradník → jeho služby → deň → čas.

Rezervácia dostane kód, dá sa stiahnuť do kalendára (.ics) a v *Môj účet* sa dá zrušiť (najneskôr 2 h vopred). Výber termínu sa zapamätá aj počas prihlasovania.

**Zamestnanec** (`/admin`):
- vytvára služby s časom potrebným na vybavenie (5 – 240 min) a voliteľnou prestávkou po termíne; určí, kto ich vybavuje, čo si má občan priniesť a aký je poplatok,
- nastavuje si pracovný čas pre stránky (dva bloky denne, napr. pred obedom a po obede) a neprítomnosť,
- vidí týždenný kalendár oddelenia, označí termín ako *Vybavené* alebo *Neprišiel*, prípadne termín zruší s dôvodom,
- zapíše telefonickú alebo osobnú objednávku aj bez konta občana.

**Pravidlá:** termíny sa ponúkajú v 15-minútovej mriežke, najskôr 1 h od teraz a najďalej 60 dní dopredu. Občan môže mať najviac 3 aktívne rezervácie. Termín nemôžu dostať dvaja ľudia naraz (zápis je zamknutý v transakcii). Pri voľbe „ktokoľvek“ sa termín pridelí menej vyťaženému kolegovi. Zatvorené dni úradu (sviatky) spravuje admin. Osobné údaje v rezerváciách sa po 12 mesiacoch anonymizujú.

## Služby s počtom kusov (napr. overovanie dokumentov)

Zamestnanec pri službe zaškrtne *„Dĺžka závisí od počtu kusov“* a nastaví:
- čas pre 1 kus (napr. 15 min),
- čas za každý ďalší kus (napr. +7 min),
- maximálny počet na jednu rezerváciu a popis toho, čo sa počíta (napr. „počet strán A4“).

Formulár hneď ukáže výsledné dĺžky (1 ks = 15 min, 10 ks = 1 h 20 min…) a ustráži limit 240 min na jednu rezerváciu.

Pri rezervácii sa občana systém spýta *„Koľko toho bude?“*. Občan zadá počet cez tlačidlá alebo rýchle voľby 1 / 2 / 5 / 10 / 20 a hneď vidí, ako dlho bude vybavenie trvať. Ponúkne sa mu iba čas, do ktorého sa celé vybavenie zmestí. Počet kusov vidí zamestnanec v kalendári, v rade na prepážke aj pri telefonickej objednávke.

## Poslanci, starosta a dvojfaktorové overenie (2FA)

**Pozvánka:** admin v časti *Používatelia a role → Pozvať* zadá meno, e-mail (súkromný alebo obecný) a rolu.
- Systém vytvorí **jednorazový aktivačný odkaz platný 72 h**. Token je za znakom `#`, takže sa nedostane do logov servera.
- Poslanec si cez odkaz nastaví heslo a hneď musí nastaviť 2FA. Bez 2FA má prístup iba na stránku Zabezpečenie.

**Spôsoby 2FA:**
1. **Odtlačok prsta / Face ID / Windows Hello (passkey, WebAuthn).** Odporúčané: prihlásenie jedným dotykom aj bez hesla a odolnosť voči phishingu. Odtlačok neopúšťa telefón, server má iba verejný kľúč.
2. **Aplikácia s 6-miestnymi kódmi (TOTP)** – Google/Microsoft Authenticator a podobné. Nastavuje sa QR kódom, ktorý generuje server bez cudzej knižnice.
3. **10 záložných jednorazových kódov** pre prípad straty telefónu.

**Ďalšie pravidlá:**
- 2FA je povinné pre adminov, starostu, poslancov a každého s prístupom do Zastupiteľstva. Ostatní si ho môžu zapnúť dobrovoľne.
- Admin vie zamestnancovi povoliť prístup do Zastupiteľstva a zresetovať 2FA (napr. pri strate telefónu). Všetko sa zapisuje do auditu.

## Priestor Zastupiteľstvo (`/zastupitelstvo`)

**Diskusie:**
- Témy sú rozdelené podľa kategórií (Rozpočet, Zasadnutia OZ, Investície…) a vyzerajú ako chat.
- K správam sa dajú pripojiť prílohy (PDF, DOCX, XLSX…, s kontrolou obsahu a integrity).
- Pri téme vidno, kto ju už **prečítal**.
- Nové príspevky prídu členom ako push upozornenie.
- Správu môže autor stiahnuť do 15 minút, neskôr iba starosta. Obsah zostáva v databáze pre evidenciu.

**Zasadnutia:** starosta zvolá zasadnutie (dátum, miesto, program).
- Automaticky sa založí téma na materiály a členovia dostanú upozornenie.
- Každý potvrdí účasť: *Prídem / Neprídem / Ospravedlňujem sa*.

**Členovia:** zoznam členov s rolou a posledným prihlásením.

Priestor je neverejný, nezobrazuje sa vo vyhľadávaní a nie je dostupný bez 2FA.

> Upozornenie: neformálna komunikácia v tomto priestore nenahrádza zákonné náležitosti zasadnutí OZ (verejnosť zasadnutí, zápisnica, uznesenia).

## Podnety občanov (bez prihlásenia)

Na stránke `/podnet` podá podnet ktokoľvek, aj anonymne:
- Vyplní kategóriu, predmet, popis a miesto. Môže priložiť fotku alebo PDF, z fotky sa automaticky odstráni GPS poloha a údaje o telefóne.
- Kontakt je nepovinný. Vidí ho iba starosta a obecný úrad, poslanci nie.
- Občan dostane **kód a kľúč** (napr. `PN-2026-0007`). Podľa nich sleduje stav, odôvodnenia a odpoveď obce. Kľúč je v databáze uložený iba ako hash.

Podnet sa okamžite zapíše do **Zastupiteľstva**:
- objaví sa v záložke *Podnety*,
- vznikne k nemu téma na diskusiu,
- členovia dostanú upozornenie.

Starosta alebo úrad mení stav podnetu:
- **stavy:** prijatý → v riešení → zaradený na zastupiteľstvo → vybavený alebo odložený,
- **vybavenie a odloženie** vyžadujú odôvodnenie, ktoré vidí aj občan,
- **ďalšie možnosti:** zverejniť odpoveď občanovi alebo zaradiť podnet ako bod programu zasadnutia. Poslanec ho môže na zasadnutie navrhnúť.

**Ochrana proti spamu** funguje bez služieb tretích strán (bez CAPTCHA): časový token formulára, skryté pole pre roboty a limit 5 podnetov za hodinu z jedného pripojenia. IP adresa sa neukladá.

## Nemenný register Zastupiteľstva (ochrana proti zmazaniu)

Každá operácia v Zastupiteľstve sa zapíše do **registra záznamov**:
- nový podnet a zmena jeho stavu,
- bod programu: návrh, zaradenie, presun, stiahnutie,
- správa a jej stiahnutie, príloha, zvolanie zasadnutia, potvrdenie účasti.

Ochrana má štyri vrstvy:

1. **Nič sa nedá zmazať cez web.** Bod programu sa dá iba *stiahnuť* alebo *presunúť* s povinným odôvodnením a ostane viditeľný ako prečiarknutý. Stiahnutá správa ostane s pôvodným znením.
2. **Poistky v databáze.** Triggery zakazujú mazanie podnetov, bodov, správ, tém, zasadnutí a príloh aj prepísanie ich textu, a to aj priamym SQL príkazom.
3. **Reťazec odtlačkov (SHA-256).** Každý záznam obsahuje odtlačok predchádzajúceho a pri vzniku obsahu sa uloží aj odtlačok jeho textu. Zmazanie, vloženie alebo úprava čohokoľvek rozbije reťazec.
4. **Kotvy mimo databázy.** Posledný odtlačok sa ukladá do každej zálohy (aj do šifrovaného zrkadla mimo budovy) a zobrazuje sa verejne ako „pečať registra“ na stránke podnetov. Aj keby niekto so správcovským prístupom k serveru vypol poistky, prepísal text a prepočítal celý reťazec, nesedel by so zálohami.

**Overenie:**
- Systém ho robí sám každých 6 hodín. Pri nezhode upozorní starostu a administrátorov.
- Ktorýkoľvek člen Zastupiteľstva ho spustí v záložke *Záznamy → Overiť celistvosť registra*.
- `npm test` tieto pokusy o manipuláciu automaticky skúša.

> Úplne zabrániť zásahu niekomu, kto ovláda server, technicky nejde. Register zaručuje, že takýto zásah **sa nedá skryť**. Preto treba mať zálohu mimo budovy (`BACKUP_MIRROR_DIR`), ku ktorej správca servera nemá prístup na zápis.

## Responzivita a „aplikácia“ bez obchodu s aplikáciami

**Prispôsobenie zariadeniam:** všetky stránky sú responzívne pre mobil, tablet aj PC. Automaticky som ich skontroloval v šírkach 390 px, 820 px a 1366 px a žiadna časť nevytŕča z obrazovky.

**Inštalácia ako aplikácia:** web je **inštalovateľný ako aplikácia (PWA)**. Na Androide alebo v Chrome/Edge sa ponúkne *Nainštalovať*, na iPhone *Zdieľať → Pridať na plochu*.

Po inštalácii sa web otvára bez lišty prehliadača. Funguje v ňom odtlačok prsta aj push upozornenia, takže **samostatná mobilná aplikácia nie je potrebná**.

## Rad na prepážke, meškanie a push upozornenia

**Zamestnanec označuje realitu:** v záložke *Dnes na prepážke* (alebo vo vyskakovacom okne) potvrdí **príchod** občana, teda začiatok vybavovania, a **odchod**, teda koniec vybavovania.

**Vyskakovacie okná sa nedajú ignorovať:**
- Keď nastane čas termínu, objaví sa okno *„Prišiel(-a) …?“* s možnosťami *Prišiel – začínam* / *Ešte neprišiel* / *Neprišiel vôbec*.
- Keď vybavovanie dosiahne plánovanú dĺžku, objaví sa *„Odišiel(-a) už …?“* s možnosťami *Odišiel – vybavené* / *Ešte vybavujem*.
- Okno sa nedá zavrieť klávesom Esc. Odložiť sa dá iba o 3 minúty, potom sa znova zobrazí, kým zamestnanec nepotvrdí.
- Ak je okno prehliadača v pozadí, bliká titulok karty, zaznie krátky tón a príde systémové upozornenie (po povolení).

**Výpočet meškania** prebieha pri každom potvrdení a každú minútu:
- Ak sa vybavovanie natiahne, systém posunie odhadovaný začiatok všetkých nasledujúcich termínov daného zamestnanca v ten deň.
- Termín sa nikdy neposunie skôr, než je jeho plánovaný začiatok.

**Upozornenie občanovi:**
- Pri meškaní od `DELAY_NOTIFY_MIN` minút (predvolene 10) dostane občan push správu s novým časom, napríklad *„Termín o 9:30 sa posúva. Stačí prísť približne o 9:50.“*
- Ak sa meškanie zmení o ďalších `DELAY_NOTIFY_STEP` minút, príde aktualizácia, aj keď sa meškanie skracuje.
- Správa sa zároveň uloží do *Môj účet*, kde je pri termíne zobrazený odhad.
- **Telefonicky objednaných** (bez konta) systém zamestnancovi zvýrazní s číslom na zavolanie.

**Push upozornenia** sú implementované bez externých knižníc:
- VAPID kľúče sa vygenerujú pri prvom štarte a sú uložené v DB, takže sú aj v zálohách. Kryptografia je overená oficiálnym testovacím vektorom z RFC 8291 (`npm test`).
- Text správy je šifrovaný end-to-end, takže Google, Mozilla ani Apple ho nevidia.
- Server posiela správy iba na známe push služby, čo je ochrana proti SSRF.
- Občan si upozornenia zapne v *Môj účet* alebo hneď po objednaní.
- Fungujú v Chrome, Edge a Firefoxe a na Androide. Na iPhone fungujú iba po pridaní webu na plochu (iOS 16.4+).
- Server potrebuje prístup na internet. Funguje to aj z `http://localhost`, v produkcii je nutné HTTPS.

**Štatistika reálneho trvania:** v časti *Služby* vidí zamestnanec priemerné a maximálne skutočné trvanie každej služby. Systém upozorní, ak plán nestačí.

## Testy

```bash
npm test
```
- Web Push sa overuje testovacím vektorom RFC 8291, TOTP vektormi RFC 6238.
- Integračný test API spustí server s dočasnými dátami a overí:
  - počet kusov a kolízie termínov,
  - povinné 2FA a jednorazové záložné kódy,
  - pozvánky a prístup do Zastupiteľstva.

## Bezpečnosť

- **2FA:** TOTP (RFC 6238, s ochranou proti opätovnému použitiu kódu), passkey (WebAuthn s povinným overením používateľa a kontrolou počítadla podpisov) a jednorazové záložné kódy (uložené iba ako hash).
- **Heslá:** scrypt (N=32768), minimálne 12 znakov, kontrola bežných hesiel. Pri neexistujúcom účte trvá odpoveď rovnako dlho ako pri existujúcom.
- **Relácie:** náhodný 256-bitový token. V DB je uložený iba jeho SHA-256. Cookie je `HttpOnly`, `SameSite=Strict`, v produkcii `Secure` a `__Host-` prefix. Relácia vyprší po 2 h nečinnosti.
- **CSRF:** token viazaný na reláciu (hlavička `X-CSRF-Token`), kontrola `Origin` a SameSite cookie.
- **Brute-force:** limit 8 pokusov za 15 min na IP a e-mail. Po 10 zlyhaniach sa účet zablokuje na 30 min. Navyše platí globálny API limit.
- **Hlavičky:** prísna CSP (žiadne inline skripty ani štýly, nič z cudzích domén), `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP a v produkcii HSTS.
- **Upload:** povolené prípony sa overujú aj podľa obsahu súboru (magic bytes). Súbory sa ukladajú pod náhodným názvom, sťahujú sa vždy ako príloha a duplicity sa odmietnu.
- **Integrita dokumentov:** každý súbor má SHA-256 a pred stiahnutím sa overí. Ak sa súbor na disku zmenil, systém ho nevydá a zapíše incident do auditu.
- **Audit:** prihlásenia, zmeny, uploady a zálohy. IP adresy sú skrátené, retencia je 365 dní.
- **SQL:** všade sa používajú parametrizované dotazy.

## GDPR

- Iba jeden nevyhnutný cookie, žiadna analytika ani nič od tretích strán (ani fonty), takže netreba cookie banner so súhlasom.
- Registrácia ukladá verziu a čas oboznámenia s informáciami o spracúvaní.
- Občan si sám stiahne svoje údaje (čl. 15/20) a sám zruší konto (čl. 17). Jeho história sa pseudonymizuje.
- `PRAGMA secure_delete` prepíše vymazané údaje nulami.
- Kamery: verejne iba prehľadové zábery, doprava sa počíta v zariadení a na server idú iba čísla.
- Text na `/ochrana-udajov` je **šablóna**. Musí ju doplniť a schváliť DPO obce. Pri kamerovom systéme treba posúdiť aj potrebu DPIA.

## Zálohovanie (3-2-1)

1. **Automaticky každý deň** o `BACKUP_TIME` (predvolene 02:30). Prvá záloha sa vytvorí hneď pri prvom štarte.
2. **Databáza** sa zálohuje cez `VACUUM INTO`, teda ako konzistentný snapshot aj za behu, s kontrolou `integrity_check`.
3. **Dokumenty:** nezmenené súbory sa hard-linkujú z predošlej zálohy, takže každá záloha je úplná, no zaberá málo miesta.
4. **Manifest** obsahuje SHA-256 každého súboru. Integritu overíte jedným klikom v admine.
5. **Atomicita:** záloha vzniká v `.partial` priečinku. Nedokončená záloha preto nikdy nevyzerá ako platná.
6. **Zrkadlo:** `BACKUP_MIRROR_DIR` je druhé úložisko (NAS, sieťový disk, `rclone mount` do cloudu v EÚ). S `BACKUP_ENCRYPTION_KEY` je šifrované AES-256-GCM.
7. **Rotácia GFS:** všetky zálohy 7 dní, potom 1 týždenná 5 týždňov a 1 mesačná 12 mesiacov. Posledná záloha sa nikdy nezmaže.

Ručné ovládanie:
```bash
npm run backup                       # záloha z príkazového riadku
npm run restore                      # zoznam záloh
npm run restore -- <ID>              # obnova (server musí byť zastavený)
npm run restore -- <ID> --mirror     # obnova zo zrkadla (dešifruje)
```
Obnova najprv overí kontrolné súčty všetkých súborov a súčasný stav odloží do `data/pred-obnovou-*`. **Obnovu skúšajte pravidelne.** Záloha, ktorú nikto neobnovil, nie je overená záloha.

## Kamery a sčítanie dopravy

- Snímky kamier sú zatiaľ **simulované (SVG)**. Reálne zapojenie: IP kamery v oddelenej VLAN → NVR alebo [MediaMTX](https://github.com/bluenviron/mediamtx) (RTSP → HLS/WebRTC) → reverse proxy. Kamera nikdy nesmie byť priamo vystavená do internetu.
- Počítanie dopravy: zariadenie na vstupe (kamera s detekciou alebo mini-PC s modelom) posiela súčty:
  ```bash
  curl -X POST http://localhost:3000/api/traffic/ingest \
    -H "Authorization: Bearer rkd_..." -H "Content-Type: application/json" \
    -d '{"cars": 42, "trucks": 3}'
  ```
  Token vygenerujete v admine v časti *Kamery a doprava*. Zobrazí sa iba raz a v DB je uložený iba jeho hash.

## Cesta do produkcie

- [ ] Reverse proxy (Caddy alebo nginx) s HTTPS. Aplikácia počúva iba na `127.0.0.1`.
- [ ] `.env`: `NODE_ENV=production`, `PUBLIC_ORIGIN=https://…`, `SEED_DEMO=0`, `BACKUP_MIRROR_DIR`, `BACKUP_ENCRYPTION_KEY` (kľúč uložiť aj mimo servera).
- [ ] Spúšťať ako systemd služba pod neprivilegovaným používateľom, `data/` s právami 700.
- [ ] Tretia kópia záloh mimo budovy (napr. `rclone sync` do EÚ cloudu s nemennými objektmi).
- [ ] Doplniť kontakty v admine, GDPR text a vyhlásenie o prístupnosti.
- [ ] E-mailové potvrdenia a SMS pre telefonicky objednaných (SMS brána).
- [ ] `VAPID_SUBJECT=mailto:podatelna@…` (kontakt pre push služby).
- [ ] Penetračný test pred spustením. Prihlásenie cez eID (slovensko.sk) pre e-podania.
- [ ] Škálovanie: pri väčšej záťaži SQLite → PostgreSQL a dokumenty → S3-kompatibilné úložisko (API sa nemení), viac inštancií za load balancerom a relácie v DB.
