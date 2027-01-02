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

Vytvoria sa pri `SEED_DEMO=1`, čo je predvolené. Všetky okrem občana majú heslo `Zamestnanec-2026!`.

| Rola | E-mail | 2FA pri prvom prihlásení |
|---|---|---|
| Zamestnanec – matrika | `matrika@ruskov.local` | nie |
| Zamestnanec – stavebný úrad | `stavebny@ruskov.local` | nie |
| Zamestnanec – dane | `dane@ruskov.local` | nie |
| Zamestnanec – majetok a stavebný úrad (dve oddelenia) | `majetok@ruskov.local` | nie |
| Starosta | `starosta@ruskov.local` | áno, povinné |
| Poslanci | `poslanec1@ruskov.local`, `poslanec2@ruskov.local` | áno, povinné |
| Občan s nádobami RU-0042 a RU-0043 (odpady, poplatok), heslo `Obcan-2026!` | `obcan@ruskov.local` | nie |

Občana si vytvoríte sami cez **Registráciu** na stránke Prihlásenie. Pred prvým prihlásením treba potvrdiť e-mail: na localhoste sa e-mail s odkazom uloží do priečinka `data/outbox/` (cestu vypíše terminál), otvorte ho a kliknite na odkaz. Ukážkové dokumenty, sumy, dopravné dáta a váženia odpadu sú vymyslené.

### 6. Stránky

| Stránka | Adresa |
|---|---|
| Úvod | http://localhost:3000/ |
| Objednanie na úrad | http://localhost:3000/objednat |
| Napíšte obci: rozcestník úradná vec (podateľňa) alebo podnet | http://localhost:3000/napiste |
| Podať a sledovať podnet (bez prihlásenia) | http://localhost:3000/podnet |
| Prihlásenie a registrácia | http://localhost:3000/prihlasenie |
| Konto občana (termíny, upozornenia, GDPR) | http://localhost:3000/ucet |
| Zabezpečenie (2FA, odtlačok prsta) | http://localhost:3000/zabezpecenie |
| Administrácia a pracovisko zamestnanca | http://localhost:3000/admin |
| Zastupiteľstvo (starosta, poslanci) | http://localhost:3000/zastupitelstvo |
| Ochrana osobných údajov | http://localhost:3000/ochrana-udajov |
| Poslať mail všetkým kontám s odberom (posiela zamestnanec, redaktor, starosta, admin) | http://localhost:3000/admin#mail |
| Podateľňa: podať na úrad, moje podania (prihlásený) | http://localhost:3000/podanie |
| Podateľňa úradu: spoločný zoznam, moje oddelenia, pridelené mne | http://localhost:3000/admin#filings |
| Reporty pre starostu, zástupcu a admina (súhrnné čísla) | http://localhost:3000/admin#reports |
| Reporty pre poslancov (súhrnné čísla) | http://localhost:3000/zastupitelstvo#reporty |
| Dochádzka: kalendáre, nastavenia, môj kód na kiosk, kto je na úrade, doplnené záznamy, plán neprítomností a schvaľovanie, PN a dovolenky, kto chýba, mesačný výkaz, nadčasy a uzávierka mesiaca, kiosky (zamestnanec, starosta, zástupca, poverené osoby, admin) | http://localhost:3000/admin#attendance |
| Dochádzka: kiosk na tablete (registrácia kódom od admina) | http://localhost:3000/kiosk |
| Tablet na úrade: Objednať sa bez konta + Dochádzka (registrácia kódom od admina) | http://localhost:3000/tablet |
| Tlačivá k službe na stiahnutie (sem vedie QR kód z tabletu) | http://localhost:3000/tlaciva?sluzba=1 |
| Kontakty na zamestnancov úradu | http://localhost:3000/kontakty |
| Kontakty a oddelenia: správa (iba admin) | http://localhost:3000/admin#contacts |
| Odpady: súčty za obec a môj odpad | http://localhost:3000/odpady |
| Odpady: nahratie CSV | http://localhost:3000/admin#waste |
| Nádoby a poplatky: majitelia nádob, ceny, zaplatené sumy | http://localhost:3000/admin#bins |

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
lib/mailer.js        odosielanie e-mailov: vlastný SMTP klient, fronta, outbox na localhoste
lib/campaigns.js     Poslať mail (všetky kontá s odberom), odber a odhlásenie z odberu
lib/waste.js         odpady: čítanie CSV, spoločný import (CSV aj API firmy), súčty a môj odpad
lib/waste-fees.js    poplatky za odpad: ceny na rok, zaplatené sumy, dočasný výpočet (computeFee)
lib/waste-owners.js  platitelia (majitelia nádob): občan, podnikateľ – FO, firma – PO, IČO, menovci st./ml., spárovanie s kontami,
                     párovacie kódy, návrhy spárovania, import platiteľov z CSV
lib/contacts.js      kontakty na zamestnancov s fotkou (súhlas so zverejnením, odstránenie skrytých údajov z fotky)
lib/filings.js       elektronická podateľňa: podania, spoločný zoznam, prevzatie, pridelenie, posunutie, stavy, odpovede, história
lib/reports.js       reporty pre vedenie obce a poslancov: iba súhrnné čísla za obdobie, tlač a CSV
lib/attendance.js    dochádzka zamestnancov (etapa A): kalendáre s platnosťou, úväzky, výnimky, sviatky, druhy času, stravné, poverenia
lib/attendance-kiosk.js dochádzka (etapa B): kiosk, QR + PIN, karta, záznamy, doplnené záznamy so schválením, doba uchovávania
lib/attendance-absences.js dochádzka (etapa C): plán neprítomností, schvaľovanie, PN/OČR, nárok na dovolenku, šifrované doklady, kto chýba
lib/attendance-months.js dochádzka (etapa D): mesačný výkaz, nadčasy a ich zostatok, chýbajúci čas, potvrdenie, schválenie a znovuotvorenie mesiaca, CSV, pripomienky
lib/imgclean.js      odstránenie skrytých údajov z fotiek (prísne pre kontakty, mierne pre podnety)
lib/departments.js   oddelenia úradu: správa adminom, záložka v sekcii Úrad, skrytie, zmazanie iba nepoužívaného
lib/profile.js       údaje konta občana (typ, meno, adresa v obci, firemné údaje) pri registrácii a v Konte
lib/service-files.js tlačivá k službám: nahrá oddelenie, stiahne ktokoľvek, QR kód pre tablet
public/files/        vzory CSV pre odpady (váženia) a platiteľov
scripts/restore.js   obnova zo zálohy
docs/                solution design (PDF, DOCX)
public/              frontend (HTML/CSS/JS bez frameworku, bez CDN)
data/                databáza, dokumenty, zálohy, outbox e-mailov (NEcommitovať)
```

## Dokumenty a úradná tabuľa (*Administrácia → Dokumenty*)
- **Kto nahráva:** iba admin alebo redaktor (rola `editor`). Zadá názov, kategóriu (Úradná tabuľa, VZN, Rozpočet, Zmluvy, Faktúry, Objednávky, Zápisnice, Tlačivá), popis, pri zmluvách a faktúrach zmluvnú stranu a sumu, dátum zverejnenia a viditeľnosť (*verejné* alebo *iba pre občanov*). Formáty PDF, DOCX, XLSX, ODT, ODS, PNG, JPG; obsah súboru sa overí podľa prípony. Každý súbor má odtlačok SHA-256, ktorý sa overí pred stiahnutím.
- **Občan bez prihlásenia** nájde verejné dokumenty na hlavnej stránke (sekcia *Všetko, čo obec zverejňuje*): hľadanie v názve, popise a zmluvnej strane, filter podľa kategórie a roka, stiahnutie. Dokumenty *iba pre občanov* vidí a stiahne iba prihlásený.
- **Obmedzenia (doterajší stav, zapísané 21. 12. 2026):** zamestnanci oddelení dokumenty nenahrávajú (napr. ekonómka potrebuje rolu redaktor); zverejnený dokument sa nedá upraviť, iba odstrániť a nahrať znova (odstránený súbor ostáva na disku aj v zálohách); nie je prepojenie na Centrálny register zmlúv ani na účtovný program – všetko sa nahráva ručne.

## E-maily

Web posiela e-maily cez vlastného SMTP klienta, bez externej knižnice. Dnes ich posiela overenie e-mailovej adresy pri registrácii a funkcia Poslať mail (pozri nižšie).

**Na localhoste (bez `SMTP_HOST`)** sa e-maily nikam neposielajú. Každý sa uloží ako súbor `.eml` do priečinka `data/outbox/` a terminál vypíše jeho cestu. Súbor otvoríte dvojklikom v Outlooku alebo v inom poštovom programe.

**V produkcii** nastavte v `.env` poskytovateľa SMTP v EÚ (premenné `SMTP_*` a `MAIL_*` sú vysvetlené v `.env.example`):
- Spojenie je vždy šifrované: port 465 (TLS) alebo 587 (STARTTLS). Nešifrované SMTP server odmietne použiť.
- E-maily idú cez frontu v databáze. Odosielajú sa postupne, najviac `MAIL_RATE_PER_MIN` za minútu (predvolene 30), aby poskytovateľ odosielanie nezablokoval.
- Pri dočasnej chybe sa odoslanie zopakuje po 1, 5, 15 a 60 minútach. Po 5 neúspešných pokusoch alebo po trvalom odmietnutí (napr. neexistujúca adresa) sa e-mail označí ako neodoslaný.
- Iba obyčajný text, bez HTML. Adresa ani predmet nesmú obsahovať zalomenie riadka (ochrana proti podvrhnutiu hlavičiek).
- Adresy odoslaných a neodoslaných e-mailov sa z fronty zmažú po 7 dňoch (GDPR).
- Pre doménu obce treba nastaviť SPF, DKIM a DMARC podľa návodu poskytovateľa, inak budú e-maily končiť v spame.
- Odkazy v e-mailoch a v pozvánkach vedú vždy na adresu z `PUBLIC_ORIGIN`, nikdy na adresu z hlavičky `Host` (tú môže podvrhnúť útočník a presmerovať odkaz na svoju stránku). Na localhoste bez nej vedú na `http://localhost:PORT`. V produkcii (`NODE_ENV=production`) server bez `PUBLIC_ORIGIN`, s adresou bez `https://` alebo s cestou za doménou odmietne štartovať.

### Overenie e-mailovej adresy pri registrácii

1. Po registrácii občan nie je prihlásený. Na jeho adresu príde e-mail s odkazom `/overenie#…`. Odkaz je jednorazový a platí 24 hodín.
2. Kým adresu nepotvrdí, prihlásiť sa nedá. Pri pokuse o prihlásenie web ponúkne *Poslať odkaz znova* (najviac 3 e-maily na jednu adresu za hodinu).
3. Po kliknutí na odkaz je konto aktívne a občan sa prihlási. Automaticky ho neprihlásime, lebo odkaz mohol otvoriť na inom zariadení.
   - Ak sa registroval počas objednávania, vybraný termín (služba, dátum, čas, počet kusov) sa zapamätá aj pre novú kartu s odkazom. Po prihlásení rezerváciu dokončí. Poznámka pre úradníka sa do tejto kópie neukladá (môže obsahovať osobné údaje) a kópia sa zmaže po použití, najneskôr po 24 hodinách. Funguje to iba v tom istom prehliadači.
4. Nepotvrdené kontá občanov sa po 7 dňoch automaticky zmažú.

**Neprezradí, kto má konto:** registrácia aj opätovné poslanie odkazu odpovedajú rovnako, či účet existuje alebo nie. Ak už konto s adresou existuje, majiteľovi príde iba upozornenie „Niekto sa pokúsil zaregistrovať s vašou adresou“ (pri nepotvrdenom konte nový odkaz). Token je za znakom `#`, takže sa nedostane do logov servera, a v databáze je iba jeho hash.

**Kto overenie nepotrebuje:** pozvaní zamestnanci, starosta a poslanci (aktivačný odkaz z pozvánky adresu overí), administrátor z prvého spustenia, ukážkové účty a všetky kontá, ktoré existovali pred zavedením overenia.

Overenie pri zmene e-mailu v konte zatiaľ nie je, lebo konto dnes zmenu e-mailu neumožňuje.

### Poslať mail

V administrácii je záložka *Poslať mail* (`/admin#mail`). Posielať môže zamestnanec, redaktor, starosta aj admin, bez limitu počtu adresátov a bez schvaľovania. Starosta má v administrácii iba túto záložku; v Zastupiteľstve má na ňu tlačidlo.

1. **Adresáti:** všetky aktívne kontá s overenou adresou, ktoré si odber nevypli – občania, zamestnanci, poslanci, starosta aj admin (rozhodnutie PO: obec komunikuje so všetkými bez ohľadu na funkciu). Odosielateľ si môže poslať správu aj sám sebe, napr. ako pripomienku. Filtre: meno a rezervácia na vybranú službu (voliteľne v rozmedzí dátumov). Zoznam ukáže mená (najviac 200) a celkový počet; jednotlivých ľudí sa dá odznačiť.
2. **Správa:** predmet, obyčajný text a voliteľne odkaz na zverejnený dokument. Tlačidlo *Poslať skúšku sebe* pošle správu iba odosielateľovi.
3. **Odoslanie:** každý adresát dostane samostatný e-mail cez frontu (nikto nevidí ostatných adresátov). Odpoveď ide na `MAIL_REPLY_TO`, inak na e-mail úradu z nastavení. Kópia správy sa uloží v konte občana medzi upozorneniami a príde aj ako push.
4. **Prehľad:** história správ s počtom adresátov, odoslaných, neodoslaných a čakajúcich. Admin vidí všetky správy, ostatní iba svoje. „Odoslané“ znamená, že e-mail prijal poštový server; či ho občan otvoril, sa zistiť nedá.

**Ochrana údajov:**
- Odosielateľ nikdy nevidí e-mailové adresy adresátov, iba mená a čísla kont. Server adresátov vždy vyberie znova, takže správa nepríde nikomu, kto si odber vypol.
- Odber (*Informácie z úradu e-mailom*) je predvolene zapnutý, aj pre kontá vytvorené pred touto funkciou (schválené PO; právny základ má potvrdiť DPO). Občan ho vypne v *Môj účet* alebo odkazom v každom e-maile (`/odhlasit#…`), a to bez prihlásenia. Odkaz je podpísaný (HMAC), takže sa nedá podvrhnúť pre cudzie konto.
- Audit zapíše odosielateľa, predmet a počet adresátov. Adresáti sa ukladajú ako čísla kont, nie ako e-maily.
- Filter podľa ulice a odberu noviniek príde, keď budú tieto údaje v systéme (fáza 2).

## Role

| Rola | Môže |
|---|---|
| `citizen` (občan) | objednať sa na úrad a zrušiť termín, vidieť dokumenty pre občanov, meniť heslo, exportovať a vymazať svoje údaje |
| `deputy` (poslanec) | priestor Zastupiteľstvo: diskusie, materiály, zasadnutia a potvrdzovanie účasti. Ako **zástupca starostu** (príznak, ktorý nastaví admin pri poslancovi) navyše nahráva údaje o odpadoch. **Povinné 2FA.** |
| `mayor` (starosta) | ako poslanec, a navyše zvoláva zasadnutia, moderuje témy (pripnutie, uzavretie) a posiela e-maily občanom (*Poslať mail*). **Povinné 2FA.** |
| `employee` (zamestnanec) | **iba na svojich oddeleniach** (môže ich mať viac): kalendár objednávok, služby (úkony s dĺžkou vybavenia) a ich tlačivá, pracovný čas a neprítomnosť; *Poslať mail* občanom. Telefonickú objednávku zapíše na **ktorékoľvek** oddelenie alebo ku kolegovi. |
| `editor` (redaktor) | navyše zverejňovať a sťahovať dokumenty a aktuality |
| `admin` | navyše spravovať používateľov a role, kamery, tokeny zariadení, zálohy, audit a nastavenia |

Rolu nastavuje admin v časti *Používatelia a role*. Zmena roly alebo zablokovanie používateľa ho okamžite odhlási.

**Oddelenia:** zamestnanec alebo admin môže pracovať na viacerých oddeleniach (napr. matrika aj dane). Prvé oddelenie s pozíciou vyberie admin už v pozvánke, ďalšie mu nastaví tlačidlom *Upraviť oddelenia* a ku každému oddeleniu zadá pozíciu (napr. „matrikárka“ v Matrike, „referentka“ v Daniach). Ľudia bez oddelenia (starosta, poslanci) majú jednu všeobecnú pozíciu.
- Zamestnanec vidí kalendár a služby všetkých svojich oddelení; v kalendári si ich prepína (*Všetky moje oddelenia* alebo jedno). V *Dnes na prepážke* vidí svoje termíny zo všetkých oddelení.
- Službu môže vybavovať každý, kto má jej oddelenie. Pracovný čas má zamestnanec jeden, takže sa termíny z rôznych oddelení neprekrývajú.
- Zamestnanec bez oddelenia nemôže vytvárať služby.
- **Odobratie oddelenia** nezruší existujúce rezervácie. Zamestnanec sa odoberie zo služieb toho oddelenia (nové termíny mu nepribudnú) a admin dostane zoznam jeho budúcich termínov, ktoré treba presunúť na kolegu.
- Každá zmena priradenia sa zapíše do auditu.

## Napíšte obci (`/napiste`)
Jedna položka v hornej ponuke namiesto dvoch (rozhodnutie PO, 21. 12. 2026). Rozcestník oddeľuje dve rôzne veci:
- **Úradná vec → podateľňa** (`/podanie`): matrika, stavebný úrad, dane a poplatky, žiadosti, oznámenia a otázky na úrad. Iba s prihlásením (konto s overeným e-mailom); neprihlásený vidí vysvetlenie a tlačidlo na prihlásenie alebo registráciu. Stránka ostáva viditeľná aj pre neprihlásených, aby občan zistil, že úradné veci sa dajú vybaviť elektronicky.
- **Podnet z obce** (`/podnet`): porucha, neporiadok, žiadosť o odstránenie niečoho, nápad, pochvala; bez prihlásenia, aj anonymne. Podnet nie je úradné podanie.

Obe stránky na seba navzájom odkazujú („Vybavujete úradnú vec? …“ / „Chcete nahlásiť poruchu? …“). Stránka podateľne zobrazuje dočasný oznam (rozhodnutie PO, 21. 12. 2026): „Podanie cez portál nenahrádza úradné elektronické podanie cez slovensko.sk s elektronickým podpisom.“ Definitívne znenie potvrdí obec alebo DPO.

## Elektronická podateľňa (`/podanie`)
Hotové etapy A (podania), B (prílohy, potvrdenie o prijatí) a C (lehoty a upozornenia, prehľad pre vedenie, export pre registratúru).
- **Občan** (prihlásený, s overeným e-mailom) vyberie oddelenie alebo *„Neviem – nech to úrad pridelí“* (spoločný zoznam), napíše predmet a text. Dostane číslo `POD-RRRR-NNNN` a **potvrdenie o prijatí** v konte aj e-mailom. V časti *Moje podania* vidí stav, odpovede úradu a môže podanie doplniť (uzavreté už nie). Najviac 10 podaní za hodinu. Anonymné veci ostávajú v podnetoch.
- **Stavy:** Prijaté → Pridelené → Vybavuje sa → Čaká na občana → Vybavené / Odložené. Pri *Čaká na občana*, *Vybavené* a *Odložené* je povinné odôvodnenie, ktoré občan uvidí. Doplnenie od občana vráti podanie do stavu *Vybavuje sa*.
- **Zamestnanec** (*Administrácia → Podateľňa*) vidí spoločný zoznam, podania svojich oddelení a podania pridelené jemu, **podania iných oddelení nevidí**. Môže podanie prevziať, prideliť kolegovi, posunúť na iné oddelenie (s povinným dôvodom), odpovedať občanovi, meniť stav a písať interné poznámky (občan ich nevidí).
- **Starosta a zástupca starostu** vidia všetky podania, aj podania iných oddelení (prehľad o úrade). Prevziať, prideliť, posunúť a vybaviť môžu iba podania oddelenia *Vedenie obce*; podania iných oddelení a spoločný zoznam sú pre nich len na čítanie (v detaile je oznam). Podanie iného oddelenia sa nedá prideliť priamo starostovi ani zástupcovi, dá sa iba posunúť na *Vedenie obce* (rozhodnutie PO, 21. 12. 2026). Admin môže všetko.
- **Upozornenia:** nové podanie pre oddelenie dostanú jeho zamestnanci (pri Vedení obce aj starosta a zástupca); podanie bez oddelenia, alebo pre oddelenie bez zamestnancov s kontom, dostanú všetci zamestnanci, starosta a zástupca. Pri pridelení dostane upozornenie pridelený, pri odpovedi a zmene stavu občan (v konte aj e-mailom).
- **Nemennosť:** obsah podania a jeho história (prevzatie, pridelenie, posunutie, stavy, odpovede, poznámky) sa nedajú zmazať ani prepísať ani priamym SQL. Podanie sa pri zrušení konta nemaže (úradná evidencia; meno a e-mail podávateľa ostávajú pri podaní). Oddelenie s podaniami sa nedá zmazať.
- **Prílohy:** občan pri podaní a pri doplnení, úrad pri odpovedi; najviac 5 súborov k jednej správe, každý do 25 MB (PDF, JPG, PNG, DOCX, XLSX, ODT, ODS). Každý súbor sa nahrá samostatne s priebehom a do odoslania sa dá odobrať; neodoslané prílohy sa zmažú po 24 hodinách (najviac 10 neodoslaných na konto, 30 nahratí za hodinu). Server overí, že obsah zodpovedá prípone, a z fotiek odstráni skryté údaje. Po odoslaní je príloha súčasťou podania a nedá sa zmazať, prepísať ani presunúť (poistky v databáze). Stiahnuť ju môže iba podávateľ a zamestnanec, ktorý podanie vidí; vždy ako súbor na stiahnutie, s kontrolou odtlačku SHA-256. Súbory sú v `data/uploads/filings` a sú súčasťou záloh. **Antivírus zatiaľ nie je** – zamestnanci vidia upozornenie; pred ostrým spustením doplniť na serveri (napr. ClamAV).
- **Nahrávanie príloh má časový limit 10 minút** (pomalé pripojenie); ostatné požiadavky musia doraziť do 2 minút.
- **Potvrdenie o prijatí** (*Moje podania* aj záložka Podateľňa): obec, číslo, dátum a čas prijatia, podávateľ, smerovanie, predmet, prílohy s odtlačkami a **odtlačok obsahu** (SHA-256 z čísla, času, podávateľa, predmetu, textu a odtlačkov príloh). Otvorí sa ako stránka na tlač; *Tlačiť → Uložiť ako PDF* (bez ďalšej knižnice).
- **Lehota na vybavenie** je 30 dní od podania. Kto podanie vybavuje, môže lehotu zmeniť (nie do minulosti, najviac rok dopredu, s povinným dôvodom). Zmena sa zapíše do internej histórie, občan ju nevidí. V zozname je vyznačené *blíži sa* (do 5 dní) a *po lehote*.
- **Pripomienky lehoty:** 5 dní pred lehotou dostane upozornenie ten, kto podanie vybavuje (ak nikto, zamestnanci oddelenia, resp. ako pri novom podaní). Po uplynutí lehoty dostanú upozornenie aj starosta a zástupca starostu. Každá pripomienka ide raz pre danú lehotu; po zmene lehoty sa pošle znova. Kým podanie *čaká na občana*, pripomienky sa neposielajú. Kontrola beží pri štarte a každú hodinu.
- **Prehľad** (starosta, zástupca starostu, admin; v záložke Podateľňa tlačidlo *Prehľad*): otvorené, neprevzaté, po lehote, s lehotou do 5 dní a vybavené za 30 dní; podľa oddelení vrátane priemerného počtu dní na vybavenie, kto koľko podaní vybavuje a zoznam podaní po lehote. Iba na čítanie, podanie sa dá otvoriť.
- **Export pre registratúru** (každý, kto pracuje v podateľni; iba podania, ktoré vidí, aj uzavreté): CSV za obdobie podľa dátumu prijatia, UTF-8 s BOM a bodkočiarkami pre Excel. Stĺpce: číslo, prijaté, podávateľ, e-mail, oddelenie, predmet, stav, vybavuje, lehota, uzavreté, počet príloh, odtlačok obsahu. Bunky začínajúce na `=`, `+`, `-`, `@` dostanú apostrof, aby ich Excel nespustil ako vzorec. Každý export sa zapíše do auditu.
- Formálne podania s právnym účinkom (správne konanie, dane, stavebné veci) idú cez slovensko.sk alebo DCOM; formulár na to upozorňuje.

## Reporty pre vedenie obce a poslancov
- Kto ich vidí: **starosta, zástupca starostu, poslanci a admin** (*Administrácia → Reporty*; poslanci v *Zastupiteľstve → Reporty*). Zamestnanci ani občania nie.
- **Iba súhrnné čísla, bez osobných údajov občanov** (rozhodnutie PO, 19. 12. 2026): žiadne mená, e-maily, adresy ani texty podaní a podnetov. Podrobnosti ostávajú v nástrojoch úradu (napr. *Prehľad* v Podateľni pre starostu a zástupcu).
- Obdobie od – do (najviac 2 roky), rýchla voľba tento/minulý mesiac a tento/minulý rok. Výstup na webe, **Tlačiť / PDF** (Tlačiť → Uložiť ako PDF) a **Stiahnuť CSV** pre Excel (UTF-8 s BOM, bodkočiarky, ochrana pred vzorcami). Každé stiahnutie CSV sa zapíše do auditu.
- Reporty:
  - **Vybavení ľudia na úrade** – vybavené termíny spolu, priemer za úradný deň, najviac za deň, objednaní online (rezervoval si sám) oproti zapísaným úradom, neprišli, zrušené, priemerná dĺžka návštevy; po dňoch a podľa oddelenia a služby.
  - **Podnety občanov** – prijaté, uzavreté, priemerný čas do uzavretia (od prijatia po poslednú zmenu stavu), otvorené; podľa stavu a kategórie.
  - **Podateľňa** – prijaté, uzavreté, uzavreté v lehote, priemerný čas vybavenia, momentálne po lehote; podľa stavu a oddelenia.
  - **Lehoty a čas vybavenia** – po mesiacoch: podania uzavreté, v lehote, priemer dní; podnety uzavreté a priemer dní.
  - **Odpady a poplatky** – kg podľa druhu a po mesiacoch, porovnanie s rovnakým obdobím minulého roka, nádoby, platitelia podľa typu; poplatky za rok konca obdobia: predpis, zaplatené, súčet nedoplatkov a preplatkov (dočasný vzorec, kým nebude VZN).
  - **Využívanie elektronických služieb** – kontá občanov, termíny online, podania cez podateľňu, podnety od prihlásených, spárovaní platitelia. Návštevníci webu sa nesledujú.
  - **Doprava na vstupoch do obce** – vozidlá spolu, nákladné, priemer za deň, najrušnejší deň; podľa vstupu a po mesiacoch.

## Dochádzka zamestnancov (*Administrácia → Dochádzka*)
Hotové etapy A (pracovné kalendáre a nastavenia), B (kiosk na úrade), B2 (kiosk bez siete a osobné odchody), C (plán neprítomností) a D (mesačný výkaz a uzávierka). Ďalšia etapa (import do DINES) je opísaná v solution designe.
- **Dochádzku majú iba kontá s rolou zamestnanec.** Starosta a zástupca starostu ju nemajú (rozhodnutie PO, 21. 12. 2026).
- **Predvolený kalendár** (Po, Ut, Št 7:30–16:00, St 7:30–18:00, Pi 7:30–13:00, obed 11:30–12:00, spolu 39 h) platí pre každého, kto nemá vlastný rozvrh. Každá zmena je nová verzia s dátumom platnosti; staršie verzie sa neprepisujú.
- **Pri zamestnancovi:** týždenný pracovný čas (zadáva sa ručne, napr. 37,5 h) a stravné lístky alebo finančný príspevok, s dátumom platnosti; vlastný rozvrh; výnimka na konkrétny deň (iný čas alebo voľný deň, s dôvodom). Ak sa súčet hodín v rozvrhu líši od úväzku, zoznam to vyznačí.
- **Zoznamy:** dni pracovného pokoja (predvyplnené 2026 a 2027 podľa zákona č. 241/1993 Z. z.; v roku 2026 podľa § 4b nie sú 8. máj a 15. september), druhy času (predvolené sa nemažú, dajú sa premenovať, skryť a doplniť o kód pre mzdy; pravidlo a jednotku pre plán neprítomností má každý druh pevne nastavené – pozri etapu C), sadzby stravného s platnosťou (zadá obec).
- **Pravidlá zmien:** zmena nemôže platiť pred 1. dňom aktuálneho mesiaca; odstrániť sa dá iba zmena, ktorá ešte nezačala platiť.
- **Kto čo môže:** zamestnanec vidí iba svoje údaje; admin mení všetky nastavenia; starosta a poverené osoby vidia všetkých len na čítanie; **poverenia** (*Schvaľovanie*, *Dochádzka – mzdy*) prideľuje a ruší **iba starosta** – vyberie oddelenie a potom človeka z neho.
- **Register dochádzky:** poverenia sa zapisujú do samostatného nemenného registra (tabuľka `attendance_ledger`, reťazec odtlačkov, zákaz zmeny a zmazania v databáze). Poslanci ho nevidia (register Zastupiteľstva je oddelený). Kotva v zálohách zatiaľ nie je. Všetky zmeny nastavení sú aj v audite.

### Etapa B – kiosk na úrade (`/kiosk`)
- **Zariadenie:** tablet s Androidom a prehliadačom Chrome (QR kódy číta vstavaný `BarcodeDetector`, bez ďalšej knižnice). Kiosk nefotí ani neukladá obraz, zaznamená iba udalosť a čas. Kamera je povolená iba na stránke `/kiosk`.
- **Registrácia tabletu:** admin vytvorí kiosk (*Dochádzka → Kiosky*) a dostane 8-miestny kód platný 15 minút; zadá ho na tablete. Tablet dostane vlastný kľúč (server ukladá iba odtlačok). Kiosk sa dá zablokovať alebo zaregistrovať nanovo (starý tablet prestane fungovať).
- **Zamestnanec:** nastaví si PIN (4 – 6 číslic, nie rovnaké číslice ani postupnosť, potvrdí heslom) a v mobile otvorí *Môj kód na kiosk* – QR kód sa mení každých 30 s a dá sa použiť raz. Na tablete vyberie udalosť a zadá PIN. Po 5 chybných PIN-och je PIN 15 minút zablokovaný a zamestnanec dostane upozornenie. Admin môže PIN zrušiť.
- **Udalosti:** príchod, odchod, služobný odchod a návrat. Obed sa neoznačuje – odpočíta sa podľa obedu v rozvrhu. Služobný odchod sa započítava do odpracovaného času.
- **Tlačená karta** s pevným kódom je výnimka, ktorú vydá admin (obrázok na tlač; kód sa znova nezobrazí). Aj s kartou sa zadáva PIN.
- **Kto je teraz na úrade** a záznamy zamestnancov vidí starosta, zástupca starostu, poverené osoby a admin.
- **Doplnené záznamy:** chýbajúci záznam (najviac 31 dní dozadu) dopĺňa starosta alebo zástupca (platí hneď) alebo osoba poverená schvaľovaním (čaká na schválenie starostom alebo zástupcom). Zamestnanec môže o doplnenie požiadať. Ukladá sa, kto zapísal, kto schválil a dôvod; do registra dochádzky ide popis bez dôvodu (iba jeho odtlačok). Zamestnanec dostane upozornenie. Záznam, ktorý nesedí s ostatnými záznamami dňa, sa odmietne. Vlastný záznam si nikto nedopĺňa ani neschvaľuje; admin záznamy nedopĺňa.
- **Nemennosť a uchovávanie:** záznamy sa nedajú zmeniť (databázový trigger). Uchovávajú sa **5 rokov** po skončení roka (rozhodnutie PO, 21. 12. 2026; admin môže nastaviť 5 – 10 rokov), potom sa automaticky zmažú. Databáza nedovolí zmazať záznam mladší ako 5 rokov.
- **GDPR:** záznamy a žiadosti zamestnanca sú v exporte *Moje údaje*. Konto so záznamami dochádzky si zamestnanec nezmaže sám (záznamy sa musia uchovať); konto deaktivuje admin.

### Etapa B2 – kiosk bez siete a osobné odchody
- **Bez siete:** záznam sa uloží v tablete s časom zadania a po obnovení spojenia sa odošle sám. PIN je v tablete zašifrovaný. Kód, PIN a nadväznosť záznamov overí až server; záznam starší ako 72 hodín odmietne. O odmietnutom zázname dostane zamestnanec upozornenie a požiada o doplnenie.
- **Ponuka udalostí (rozhodnutie PO, 2. 1. 2027):** kto nie je v práci, vidí iba *Príchod*; kto je v práci, vidí všetky používané odchody, aj v deň voľna a po pracovnom čase; z osobného odchodu sa treba najprv vrátiť; zo služobného odchodu sa dá vrátiť alebo odísť. Bez spojenia tablet stav nepozná, preto ponúkne všetko a nesprávny záznam odmietne server.
- **Odchod bez návratu** uzavrie deň sám. Práca sa počíta do odchodu a zvyšok pracovného času sa zapíše do plánu neprítomností: pri osobnom odchode ako jeho druh času, pri služobnom ako *Služobná cesta* bez schvaľovania. V deň bez rozvrhu alebo po pracovnom čase sa zapíše iba odchod. Zabudnutý obyčajný *Odchod* treba doplniť.
- **Druhy odchodov** spravuje admin (*Dochádzka → Druhy odchodov na kiosku*): názov na tlačidle, druh času, kód pre mzdy, poradie, zobrazenie. Použitý odchod sa pri zmazaní iba skryje. *Odchod* a *Služobný odchod* sa dajú iba premenovať, zoradiť a doplniť o kód. Odchodu sa nedá priradiť PN, dovolenka ani druh, ktorý sa počíta ako práca.
- **Kód pre mzdy** je aj pri druhoch času. Zatiaľ sa iba eviduje, do exportov sa nedostáva (etapa DINES).
- **Podmienka:** stránka musí bežať cez HTTPS s dôveryhodným certifikátom (alebo na localhoste).
- **Otestované 2. 1. 2027** (Galaxy Tab S7, Chrome, HTTPS v domácej sieti): čítanie QR kamerou, záznam so sieťou, záznam bez siete, otvorenie stránky bez siete, automatické odoslanie.
- **NEOTESTOVANÉ na tablete, treba otestovať:** (1) nesprávny PIN zadaný bez siete – odmietnutie a upozornenie zamestnanca; (2) výpadok servera pri zapnutej Wi-Fi – prechod do režimu bez siete a späť; (3) nová ponuka odchodov – iba *Príchod* mimo práce, všetky odchody v práci, pridanie a skrytie odchodu adminom, zoznam bez siete; (4) služobný odchod bez návratu v pracovný deň – zvyšok dňa ako *Služobná cesta*. Body 3 a 4 zatiaľ overili iba automatické testy.
- **Obmedzenie:** QR kód vytvára server. Ak server nefunguje alebo mobil nemá internet, nový kód sa nezobrazí; použije sa tlačená karta alebo sa záznam doplní dodatočne.

### Etapa C – plán neprítomností (*Dochádzka → Plán neprítomností*)
Rozsah schválil PO 21. 12. 2026. Neprítomnosť sa už nezadáva v Objednávkach; staré záznamy z objednávania sa pri prechode na verziu databázy 26 preniesli ako schválené (s „dovolenkou“ v dôvode ako *Dovolenka*, inak ako *Iná neprítomnosť*).
- **Druhy a pravidlá:** dovolenku (po dňoch alebo poldňoch), čerpanie náhradného voľna, neplatené voľno, služobnú cestu, prácu z domu a inú neprítomnosť **schvaľuje** starosta, zástupca starostu alebo osoba poverená *Schvaľovaním*. Lekára, sprevádzanie k lekárovi a prekážku v práci zamestnanec **iba oznámi** v hodinách od – do a priloží doklad. **PN** zapisuje starosta alebo osoba poverená *Dochádzkou – mzdy* (s číslom ePN z eSlužieb Sociálnej poisťovne alebo so skenom papierovej PN). **OČR** oznámi zamestnanec s potvrdením od lekára, bez čísla ePN; môže ho zapísať aj mzdová agenda. Starosta dochádzku nemá; jeho záznamy sú informatívne.
- **Termíny pre občanov** blokuje už podaná žiadosť (celý deň, dopoludnie, popoludnie alebo hodiny); po zamietnutí, stiahnutí alebo zrušení sa uvoľnia. Ak sú v tom čase objednaní občania, zamestnanec aj schvaľovateľ uvidia ich zoznam s kódom termínu na presun.
- **Stiahnutie a zrušenie:** neschválenú žiadosť zamestnanec stiahne kedykoľvek; schválenú pred začiatkom iba požiada o zrušenie a schvaľovateľ súhlasí alebo ju ponechá; po začatí ju opraví iba schvaľovateľ s dôvodom. Vlastnú žiadosť vybavuje iná osoba. Všetko ide do registra dochádzky – bez druhu neprítomnosti a poznámok (tie sú iba v odtlačku).
- **Dovolenka:** nárok a prenesené dni na rok zadáva mzdová agenda (portál nárok nepočíta). Zamestnanec vidí zostatok za tento rok a, keď už existuje nárok alebo žiadosti, aj za budúci; pri prečerpaní dostane upozornenie. Pracovné dni sa počítajú podľa rozvrhu zamestnanca bez sviatkov.
- **Doklady** (PDF, JPG, PNG, do 10 MB, najviac 5 k jednej neprítomnosti) sú v `uploads/att-docs` **zašifrované** (AES-256-GCM). Otvoriť ich môže iba zamestnanec, starosta a mzdová agenda; každé otvorenie je v audite. Kto doklad nahral, môže ho odstrániť. Mažú sa 5 rokov po skončení roka neprítomnosti (konečnú lehotu potvrdí obec alebo DPO); záznamy o neprítomnosti podľa doby uchovávania dochádzky (5 – 10 rokov).
- **Kľúč na šifrovanie dokladov:** `FILES_ENCRYPTION_KEY` (64 hex znakov). Ak nie je nastavený, pri prvom doklade sa vytvorí súbor `data/secrets/files.key`. **Kľúč nie je v zálohách** – jeho kópiu uložte mimo servera, inak sa doklady zo zálohy neobnovia.
- **Kto chýba:** všetci zamestnanci, starosta, zástupca a admin vidia, kto a kedy chýba (po 31 dňoch šípkami) – nikdy nie dôvod.
- **Pravidlá z implementácie:** jeden záznam neprechádza cez Nový rok (zadá sa ako dve časti); vlastné žiadosti a oznámenia najviac 31 dní dozadu a rok dopredu, najviac 60 dní v jednom zázname; mzdová agenda a opravy najviac rok dozadu; vlastnú PN osoby z mzdovej agendy zapisuje iná oprávnená osoba. Neprítomnosti, nárok na dovolenku a názvy dokladov sú v exporte *Moje údaje*.
- **Obmedzenia:** pracovníci s rolou admin, ktorí obsluhujú objednávky, si neprítomnosť zadať nemôžu; admin pri druhoch času zatiaľ nevidí ani nemení pravidlo a jednotku (nový druh sa schvaľuje a zadáva po celých dňoch); prenesené staré záznamy majú vždy 1 deň, aj keď išlo o nepracovný deň.

### Etapa D – mesačný výkaz a uzávierka (*Dochádzka → Môj mesačný výkaz*, *Mesačné výkazy*)
Rozsah schválil PO 21. 12. 2026 („podľa odporúčaní“).
- **Začiatok evidencie:** výkazy sa počítajú od dátumu, ktorý nastaví admin (*Mesačné výkazy → Dochádzka sa eviduje od*). Pri prechode na verziu databázy 27 sa nastaví 1. deň nasledujúceho mesiaca (pri inštalácii v decembri 2026 je to 1. 1. 2027). Dátum nemožno posunúť za mesiac, ktorý je už uzavretý.
- **Fond pracovného času** = minúty podľa rozvrhu v pracovných dňoch bez sviatkov. Ak sa rozvrh líši od týždenného pracovného času, výkaz to vyznačí.
- **Odpracovaný čas** z kiosku (obed sa odpočíta podľa rozvrhu); služobná cesta a práca z domu z plánu neprítomností sa pripočítajú, ostatné neprítomnosti znížia, koľko sa v daný deň očakáva. Celodenná služobná cesta nedáva stravné; krátka cesta označená na kiosku sa počíta ako práca.
- **Nadčas:** kandidát je denný prebytok aspoň 15 minút, zaokrúhlený nadol na 15 minút, a celá práca v deň bez rozvrhu. Schvaľuje ho (aj čiastočne, s dôvodom) starosta, zástupca alebo osoba poverená schvaľovaním či mzdovou agendou. Zostatok sa vedie po mesiacoch, čerpá sa od najstarších (náhradné voľno a vyplatenie); mzdová agenda vidí upozornenie na nadčasy staršie ako 4 mesiace (§ 121 ZP). Nič sa nevypláca automaticky – vyplatenie zapíše mzdová agenda alebo starosta.
- **Chýbajúci čas** (aspoň 15 minút) sa iba ukáže; mesiac sa uzavrie, až keď ho schvaľovateľ pri každom dni vysvetlí. Nič sa automaticky neodpočíta ani neprenáša.
- **Uzavretie mesiaca:** zamestnanec potvrdí výkaz od 1. dňa nasledujúceho mesiaca, starosta alebo zástupca ho schváli (výkaz sa zmrazí s odtlačkom). Uzavretiu bránia neschválené nadčasy, nevysvetlený chýbajúci čas, nevybavené žiadosti o neprítomnosť alebo o doplnenie záznamu, chýbajúce doklady a neplatné dni. Schvaľovateľ môže mesiac vrátiť zamestnancovi; starosta ho môže s dôvodom znovu otvoriť (zápis do registra) a potom sa znova potvrdzuje a schvaľuje. Do uzavretého mesiaca nemožno zapisovať záznamy ani neprítomnosti.
- **Potvrdenie za zamestnanca** (napr. celý mesiac na PN): starosta, zástupca alebo mzdová agenda, ak zamestnanec nepotvrdil a je dnes neprítomný alebo už uplynul 4. pracovný deň nasledujúceho mesiaca. Dôvod je povinný a ide do registra (iba odtlačok); zamestnanec dostane upozornenie. Schvaľuje iná osoba z vedenia, starosta môže schváliť aj mesiac, ktorý sám potvrdil.
- **Pripomienky:** zamestnancovi 2. pracovný deň, starostovi 4. pracovný deň nasledujúceho mesiaca.
- **Výstupy:** tlač výkazu (*Uložiť ako PDF* v prehliadači) a CSV v UTF-8 s oddeľovačom `;` (súhrn za mesiac a dni). Mzdová agenda vidí stav všetkých mesiacov. Mesiace, nadčasy, vyplatenia a vysvetlenia sú v exporte *Moje údaje*.
- **Pravidlá z implementácie (potvrdené PO 31. 12. 2026):** predvolený začiatok evidencie 1. 1. 2027; uzavretiu bránia aj nevybavené žiadosti, doplnené záznamy a neplatné dni; nikto nerozhoduje o vlastných nadčasoch, chýbajúcom čase ani vyplateniach.
- **Obmedzenia:** zapísané vyplatenie nadčasov sa nedá zmazať; čerpanie nadčasov od najstarších a upozornenie na nadčasy staršie ako 4 mesiace nemajú vlastný automatický test; sadzby stravného nie sú zadané (výkaz ukazuje „sadzba nezadaná“); okná na zadanie nadčasu, vysvetlenia, schválenia a potvrdenia za zamestnanca neboli vyskúšané klikaním v prehliadači (pokrývajú ich testy API).

### Tablet na úrade (`/tablet`)
Jeden tablet pri vchode slúži občanom aj zamestnancom (rozhodnutie PO, 21. 12. 2026).
- **Objednať sa** je predvolené okno na celú obrazovku. Občan sa objedná **bez konta**: oddelenie → služba → deň (po 14 dňoch šípkami Späť / Ďalej, najviac 60 dní dopredu ako na webe) → čas → zoznam dokladov, ktoré si má priniesť (potvrdí, že rozumie – rovnako pri objednávke na webe; doklady zadáva zamestnanec oddelenia pri službe, oddelené bodkočiarkou alebo novým riadkom) → meno a priezvisko + telefón → informácia o spracovaní údajov → kód termínu na obrazovke (SMS sa neposiela). Na jedno telefónne číslo najviac 2 aktívne termíny; z jedného tabletu najviac 30 objednávok za hodinu. Po 2 minútach bez dotyku sa formulár vymaže.
- Objednávka bez konta ide **iba zo zaregistrovaného tabletu** (rovnaký kľúč ako kiosk dochádzky), z verejného webu nie. Na úrade sa ukáže v kalendári a v rade s menom a telefónom („objednané na tablete na úrade“); zrušiť ju môže iba úrad. Meno a telefón sa vymažú 365 dní po termíne (ako pri telefonických objednávkach). Text v Ochrane osobných údajov je návrh na posúdenie DPO.
- **Dochádzka** sa otvorí okrúhlym tlačidlom vpravo dole (140 px). Potom je na celej obrazovke a v rohu je tlačidlo *Objednať sa*. Späť na objednávanie sa tablet prepne sám po 60 sekundách bez dotyku alebo 5 sekúnd po zázname. Kamera beží iba počas zobrazenej dochádzky.

**Test na počítači:**
1. Spustite server (`npm start`) a prihláste sa ako admin: *Administrácia → Dochádzka → Kiosky → Vytvoriť kiosk*, opíšte kód.
2. Otvorte tablet ako samostatné okno: `"C:\Program Files\Google\Chrome\Application\chrome.exe" --app=http://localhost:3000/tablet` (celá obrazovka F11; režim bez ovládania prehliadača: `--kiosk`, zavrie sa Alt+F4). Alebo otvorte http://localhost:3000/tablet v bežnej karte. Zadajte kód.
3. Dochádzka: v inom prehliadači (alebo okne inkognito) sa prihláste ako zamestnanec, nastavte PIN, otvorte *Môj kód na kiosk* a kliknite **Kopírovať kód (test)** (tlačidlo je iba na localhoste). Na tablete ho vložte do *Zadať kód ručne* do 30 sekúnd. Chrome na Windows nevie čítať QR kamerou; kameru vyskúšajte na tablete s Androidom.

## Kontakty na zamestnancov (`/kontakty`)
- Stránka **Kontakty** zobrazí zamestnancov podľa oddelení: fotka (alebo iniciály), meno s titulom, pozícia, služobný telefón, mobil a e-mail. Pri oddelení je aj jeho spoločný telefón, e-mail a miesto. Kontakt vo viacerých oddeleniach je v každom z nich. **Oddelenie je pri kontakte povinné**, aby občan vedel, kam píše. Odkaz *Kontakt* v menu vedie sem, úradné hodiny a adresa ostávajú v pätičke.
- Kontakty oddelenia sú aj pri oddelení v sekcii *Úrad* na úvodnej stránke.
- **Spravuje iba admin** (*Administrácia → Kontakty*): pridanie, úprava, poradie, skrytie a zmazanie. Kontakty sú **samostatné záznamy, nezávislé od prihlasovacích kont** (kontakt môže mať aj človek bez konta).
- **Fotka iba so súhlasom zamestnanca:** nahrať ju možno len po zaškrtnutí súhlasu; uloží sa, kedy a kto súhlas zaznamenal. Pri odvolaní súhlasu admin fotku odstráni a súbor sa zmaže zo servera.
- Fotka sa v prehliadači zmenší na štvorec 400 × 400 (JPEG). Server prijme iba JPG alebo PNG do 2 MB, overí obsah a odstráni skryté údaje (EXIF vrátane GPS, komentáre, textové údaje PNG). Fotky sú v `data/uploads/contacts` a sú súčasťou záloh; pri vydaní sa kontroluje odtlačok SHA-256.
- **E-maily sú skryté pred robotmi:** verejné API posiela adresu zakódovanú a čitateľnú ju zloží až prehliadač. Je to ochrana pred jednoduchými robotmi, ktoré zbierajú adresy, nie pred cieleným útokom.
- Každá zmena (vrátane fotky a jej odstránenia) sa zapisuje do auditu. Ukážkové kontakty (bez fotiek) sa vytvoria pri `SEED_DEMO`.
- **Oddelenia a úseky** spravuje admin v tej istej záložke (*Kontakty a oddelenia*): názov, popis, čo oddelenie vybavuje, miesto, spoločný telefón a e-mail, ikona, poradie. Predvolené oddelenia podľa obecruskov.sk/kontakt: Vedenie obce, Matrika a evidencia obyvateľov, Stavebný úrad a územný rozvoj, Správa daní a majetku, Sociálna starostlivosť, Školská jedáleň, Prevádzka a údržba obce.
  - *Záložka v sekcii Úrad*: oddelenie sa zobrazí aj na úvodnej stránke a pri objednávaní termínu (predvolene iba Matrika, Stavebný úrad a Správa daní a majetku). Ostatné sú iba na stránke Kontakty.
  - *Zobraziť na webe*: skryté oddelenie ani jeho kontakty nie sú verejné.
  - **Zmazať sa dá iba nepoužívané oddelenie** (bez kontaktov, zamestnancov, služieb, podaní a poverených osôb dochádzky); používané sa dá skryť. Adresa oddelenia (napr. `/#matrika`) sa pri premenovaní nemení.
  - Predvolené oddelenia sa vytvoria iba do prázdnej databázy, zmazané oddelenie sa pri reštarte nevráti.

## Oddelenia a objednávanie (v štýle Reservio)

Oddelenia **Matrika**, **Stavebný úrad** a **Správa daní a majetku** sa vytvoria automaticky. Na úvodnej stránke majú vlastnú sekciu s agendou, ľuďmi a službami.

**Občan sa môže objednať tromi spôsobmi** (`/objednat`):
1. **Podľa služby:** oddelenie → úkon → kto (alebo „ktokoľvek“) → deň → čas → potvrdenie.
2. **Podľa termínu:** vyberie deň a vidí všetky služby s voľnými časmi.
3. **Ku konkrétnej osobe:** úradník → jeho služby → deň → čas.

Rezervácia dostane kód, dá sa stiahnuť do kalendára (.ics) a v *Môj účet* sa dá zrušiť (najneskôr 2 h vopred). Výber termínu sa zapamätá aj počas prihlasovania.

**Zamestnanec** (`/admin`):
- vytvára služby s časom potrebným na vybavenie (5 – 240 min) a voliteľnou prestávkou po termíne; určí, kto ich vybavuje, čo si má občan priniesť a aký je poplatok,
- nastavuje si pracovný čas pre stránky (dva bloky denne, napr. pred obedom a po obede); neprítomnosť plánuje v *Dochádzke* a v tom čase mu systém termíny neponúka,
- vidí týždenný kalendár oddelenia, označí termín ako *Vybavené* alebo *Neprišiel*, prípadne termín zruší s dôvodom,
- zapíše telefonickú alebo osobnú objednávku aj bez konta občana – **na ktorékoľvek oddelenie alebo ku konkrétnemu kolegovi** (občan sa mohol dovolať na zlé číslo; rozhodnutie PO, 21. 12. 2026). Formulár ukáže pás 14 dní s počtom voľných termínov z kalendára vybraného kolegu alebo oddelenia (šípkami o 14 dní) a voľné časy. Po zápise ostane v okne kód, termín a čo si má občan priniesť, aby ich pracovník prečítal občanovi. Vybraný kolega (pri „ktokoľvek“ všetci, ktorí službu vybavujú) dostane upozornenie v portáli – kto objednávku zapísal, bez mena a telefónu občana. Objednávku potom vidí a spravuje iba oddelenie, ktorému patrí; pracovník iného oddelenia vidí iba voľné časy, nie cudzie objednávky,
- nahrá k službe **tlačivá na stiahnutie** (pozri nižšie).

**Čo si priniesť:** doklady zadáva zamestnanec pri službe (oddelené bodkočiarkou alebo novým riadkom). Občan ich na webe aj na tablete vidí ako zoznam a pred objednaním potvrdí, že rozumie, čo si má priniesť.

**Tlačivá na stiahnutie** (rozhodnutie PO, 21. 12. 2026): pracovník oddelenia služby (alebo admin) ich nahrá v *Administrácia → Služby na objednanie* pri službe. Povolené sú PDF, DOCX, XLSX, ODT a ODS, najviac 10 MB na súbor a 10 tlačív na službu; obsah musí zodpovedať prípone a rovnaký súbor sa pri službe nenahrá dvakrát. Stiahnuť si ich môže **ktokoľvek bez prihlásenia** – pri výbere služby, v potvrdení a po objednaní na webe, a na stránke `/tlaciva?sluzba=<id>`. Tablet ukáže názvy tlačív a QR kód na túto stránku (na localhoste vedie QR na `localhost`, mobil ho neotvorí). Pri stiahnutí sa overí odtlačok SHA-256. Odstránené tlačivo sa už nedá stiahnuť, súbor a záznam ostávajú na serveri a v zálohách. Antivírusová kontrola nahratých súborov zatiaľ nie je (pozri *Cesta do produkcie*).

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
- Vyplní kategóriu (cesty a doprava, verejný poriadok a bezpečnosť, životné prostredie a zeleň, odpady, osvetlenie, žiadosť o odstránenie, návrh pre zastupiteľstvo, pochvala, iné), predmet, popis a miesto. Môže priložiť fotku alebo PDF, z fotky sa automaticky odstráni GPS poloha a údaje o telefóne.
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
- E-maily: skladanie správy a diakritika v predmete, ochrana proti podvrhnutiu hlavičiek, celá SMTP komunikácia s testovacím serverom, odmietnutý príjemca, zákaz nešifrovaného spojenia, limit fronty a outbox.
- Integračný test API spustí server s dočasnými dátami a overí:
  - overenie e-mailu pri registrácii (odkaz z outboxu, jednorazovosť, limit opätovného poslania, rovnaká odpoveď pri existujúcej adrese),
  - počet kusov a kolízie termínov,
  - povinné 2FA a jednorazové záložné kódy,
  - pozvánky a prístup do Zastupiteľstva,
  - viac oddelení na zamestnanca (služby iba na vlastných oddeleniach, odobratie oddelenia a zoznam termínov na presun, pozvánka s oddelením),
  - odkaz v pozvánke vedie na nastavenú adresu webu aj pri podvrhnutej hlavičke `Host`,
  - odpady (verejné súčty bez čísel nádob, skryté malé súčty, môj odpad, CSV s kontrolou a prepisom, majitelia nádob a menovci st./ml., podnikatelia a firmy s IČO a prevádzkami, cenník podľa kategórie a ročný paušál, párovací kód (domácnosť, prevádzky s rovnakým IČO, upozornenie, odpojenie občanom, obmedzenie pokusov), registrácia s typom, adresou a kódom, Moje údaje, návrhy spárovania, import platiteľov z CSV, spárovanie a odpojenie kont, priradenie a veľkosti nádob úradom, povinné a jedinečné číslo čipu pri priradení, výmena čipu so zablokovaním starého a históriou, ceny a zaplatené sumy od zamestnanca, preplatok a nedoplatok, API bez tokenu vypnuté); výpočet poplatku a čítanie súm v eurách majú samostatný test; čítanie CSV má samostatný test (UTF-8 aj windows-1250, `;` aj `,`, chybné riadky),
  - Poslať mail (bez e-mailových adries pre odosielateľa, filtre, skúšobná správa, kópia v konte, odhlásenie odkazom a podvrhnutý odkaz, odhlásený občan nedostane správu),
  - dochádzka: kalendáre a nastavenia, kiosk (QR + PIN), doplnené záznamy a plán neprítomností (žiadosť a schválenie, lekár v hodinách, poldeň, PN s ePN, nárok a zostatok dovolenky, zrušenie so súhlasom, blokovanie termínov a objednaní občania na presun, šifrované doklady a prístup k nim, kalendár bez dôvodu, register bez druhu, export GDPR) a mesačný výkaz (fond bez sviatkov, nadčas po štvrťhodinách a čiastočné schválenie, vysvetlenie chýbajúceho času, stravné, potvrdenie a schválenie, potvrdenie za neprítomného zamestnanca, zákaz zmien v uzavretom mesiaci, znovuotvorenie, začiatok evidencie, vyplatenie nadčasov, CSV, register bez dôvodov, export GDPR).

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
- Konto, ktorého e-mail občan nepotvrdí do 7 dní, sa automaticky zmaže.
- Odber informácií z úradu e-mailom si občan vypne v konte alebo odkazom v každom e-maile; stav odberu je súčasťou exportu údajov.
- Odpady: verejne iba súčty z aspoň 5 nádob; váženia nádoby vidí iba občan, ktorého konto úrad spároval s majiteľom nádoby, a sú súčasťou exportu jeho údajov. Pri zrušení konta sa zruší iba spárovanie; majiteľ, nádoby, zaplatené sumy aj váženia ostávajú ako evidencia obce. Majiteľ, nádoby a zaplatené sumy sú súčasťou exportu údajov.
- Občan si sám stiahne svoje údaje (čl. 15/20) a sám zruší konto (čl. 17). Jeho história sa pseudonymizuje.
- `PRAGMA secure_delete` prepíše vymazané údaje nulami.
- Kamery: verejne iba prehľadové zábery, doprava sa počíta v zariadení a na server idú iba čísla.
- Text na `/ochrana-udajov` je **šablóna**. Musí ju doplniť a schváliť DPO obce. Časť *Odpady a poplatok za odpad* je samostatne označený návrh; právny základ a doby uchovávania označené [overiť] doplní DPO a po schválení treba zvýšiť `CONSENT_VERSION`. Pri kamerovom systéme treba posúdiť aj potrebu DPIA.

## Zálohovanie (3-2-1)

1. **Automaticky každý deň** o `BACKUP_TIME` (predvolene 02:30). Prvá záloha sa vytvorí hneď pri prvom štarte.
2. **Databáza** sa zálohuje cez `VACUUM INTO`, teda ako konzistentný snapshot aj za behu, s kontrolou `integrity_check`.
3. **Dokumenty:** nezmenené súbory sa hard-linkujú z predošlej zálohy, takže každá záloha je úplná, no zaberá málo miesta.
4. **Manifest** obsahuje SHA-256 každého súboru. Integritu overíte jedným klikom v admine.
5. **Atomicita:** záloha vzniká v `.partial` priečinku. Nedokončená záloha preto nikdy nevyzerá ako platná.
6. **Zrkadlo:** `BACKUP_MIRROR_DIR` je druhé úložisko (NAS, sieťový disk, `rclone mount` do cloudu v EÚ). S `BACKUP_ENCRYPTION_KEY` je šifrované AES-256-GCM.
7. **Doklady k neprítomnosti** (dochádzka) sú v `uploads/att-docs` už zašifrované kľúčom `FILES_ENCRYPTION_KEY` (alebo `data/secrets/files.key`). Tento kľúč záloha neobsahuje – uložte ho zvlášť mimo servera.
8. **Rotácia GFS:** všetky zálohy 7 dní, potom 1 týždenná 5 týždňov a 1 mesačná 12 mesiacov. Posledná záloha sa nikdy nezmaže.

Ručné ovládanie:
```bash
npm run backup                       # záloha z príkazového riadku
npm run restore                      # zoznam záloh
npm run restore -- <ID>              # obnova (server musí byť zastavený)
npm run restore -- <ID> --mirror     # obnova zo zrkadla (dešifruje)
```
Obnova najprv overí kontrolné súčty všetkých súborov a súčasný stav odloží do `data/pred-obnovou-*`. **Obnovu skúšajte pravidelne.** Záloha, ktorú nikto neobnovil, nie je overená záloha.

## Odpady (`/odpady`)

Firma pri vývoze váži nádoby. Obec zverejňuje súčty a občan vidí vážený odpad svojej nádoby. Stav: **ukážka na prezentáciu**; zdroj ostrých údajov (Excel alebo API firmy) sa ešte zisťuje, pripravené sú obe cesty.

**Verejná stránka** (tlačidlo *Odpady* v hlavnej ponuke):
- Prepínač *Rok* / *Mesiac* / *Posledný zber*, výber roka a mesiaca.
- Súčty podľa druhu (zmesový komunálny, plasty, papier, sklo, bio) a graf podľa mesiacov.
- Súčet z menej ako 5 nádob sa nezobrazí (—), aby sa z neho nedala vyčítať jedna domácnosť. Čísla nádob sa verejne nezobrazujú nikde.
- Prihlásený občan vidí navyše *Môj odpad*: posledný zber, súčet za zvolené obdobie a celkové množstvo, spolu aj po druhoch, a *Poplatok za odpad* za zvolený rok (pozri nižšie).

**Majitelia nádob a prepojenie s občanom:** nádoby a platby patria **majiteľovi**, ktorého eviduje úrad (admin alebo zamestnanec): meno, priezvisko, číslo domu (oficiálne má Ruskov iba čísla domov, napr. *Ruskov 123*) a nepovinne neoficiálny názov ulice. Majiteľ nemusí mať konto na webe. Na rovnakom čísle domu nesmú byť dvaja s rovnakým menom bez rozlíšenia **st.** alebo **ml.** (porovnanie nerozlišuje diakritiku); ak chýba rozlíšenie menovcovi, zobrazí sa upozornenie. Úrad potom **spáruje** majiteľa s kontom občana podľa e-mailu (iba overený občan); spárovať sa dá viac kont jednej domácnosti (napr. manželia) a ktorékoľvek sa dá odpojiť. Spárovaný občan vidí nádoby, váženia a poplatok majiteľa.

**Podnikatelia a firmy:** platiteľ je jedného z troch typov: *občan*, *podnikateľ – fyzická osoba* (meno, priezvisko, obchodné meno, IČO, sídlo) alebo *firma – právnická osoba* (obchodné meno, IČO, sídlo, nepovinne kontaktná osoba). Podnikateľ aj firma majú nepovinne DIČ (10 číslic), IČ DPH (SK + 10 číslic) a názov prevádzky. IČO sa overuje kontrolnou číslicou a staršie IČO sa doplní úvodnými nulami. Číslo domu je pri nich miesto nádob v Ruskove; sídlo môže byť kdekoľvek. **Každá prevádzka je samostatný platiteľ** (iné číslo domu alebo iný názov prevádzky), tá istá prevádzka sa nedá založiť dvakrát. Jedno konto sa dá spárovať so všetkými prevádzkami aj s domácnosťou. Pravidlo menovcov st./ml. platí iba pre občanov. Overenie IČO v registri právnických osôb (RPO) je zapísané ako budúce rozšírenie, zatiaľ sa nerobí.
 **Registrácia a Moje údaje:** pri registrácii občan vyberie *Občan*, *Podnikateľ – fyzická osoba* alebo *Firma – právnická osoba*. Meno a priezvisko sú dve polia (pri firme ide o osobu, ktorá konto používa). Občan môže nepovinne vyplniť adresu v obci (číslo domu, ulica, st./ml.), podnikateľ a firma zadajú obchodné meno a IČO, nepovinne DIČ, IČ DPH a sídlo. Ak na zadanom čísle domu už evidujeme osobu s rovnakým menom (platiteľa alebo konto), formulár upozorní a registrácia pokračuje až po druhom kliknutí (môže ísť o tú istú osobu) alebo po výbere st./ml.; upozornenie neprezradí nič ďalšie a platí preň limit 10 overení za hodinu z jednej IP. Nepovinný **kód z obecného úradu** sa pri registrácii overí a po potvrdení e-mailu sa konto samo spáruje (občan dostane upozornenie o výsledku). Údaje sa dajú upraviť v *Konte → Moje údaje* a sú súčasťou exportu údajov. Limit 5 registrácií za hodinu z jednej IP platí pre skutočné vytvorenie konta; chybné kódy a overenia menovcov majú vlastné limity.

**Návrhy spárovania:** na karte platiteľa úrad vidí *Možné kontá* – overené občianske kontá so zhodným IČO alebo menom a číslom domu – a spáruje ich jedným kliknutím po potvrdení. Automaticky sa nič nespáruje.

**Import platiteľov z CSV** (*Nádoby a poplatky → Import platiteľov z CSV*): stĺpce `typ;meno;priezvisko;st_ml;cislo_domu;ulica;obchodne_meno;ico;dic;ic_dph;sidlo;prevadzka;kontaktna_osoba`, vzor na `/files/platitelia-vzor.csv`. Typ je občan, podnikateľ alebo firma (prázdny = občan). Najprv sa súbor iba skontroluje (počet nových a odmietnutých riadkov s dôvodom, upozornenia na menovcov), potom sa uloží. Platia rovnaké kontroly ako pri ručnom zakladaní, menovci a duplicitné prevádzky sa nájdu aj v rámci súboru. Limit 2 MB a 5 000 riadkov.

**Párovací kód:** na karte platiteľa úrad klikne na *Vytvoriť párovací list* a vytlačí list s menom, adresou, kódom a návodom. Kód má 8 znakov (bez 0/O, 1/I/L, tvar `K7M4-9PQX`), úrad ho vidí iba pri vytvorení a v databáze je iba jeho odtlačok. Kód platí **365 dní** pre celú domácnosť alebo firmu (najviac 5 kont na platiteľa); pri podnikateľovi a firme spáruje **všetky prevádzky s rovnakým IČO**. Nový kód zruší starý, už spárované kontá ostanú. Občan po prihlásení otvorí *Odpady → Mám kód z obecného úradu* (odkaz je aj v Konte), zadá kód, uvidí, komu patrí, a potvrdí. Na kód sa dá použiť najviac 5 chybných pokusov za hodinu na konto aj IP adresu. Ostatné spárované kontá dostanú pri pripojení nového konta upozornenie (v Konte aj push). Občan sa môže od platiteľa sám odpojiť. Vytvorenie kódu, spárovanie, chybné pokusy aj odpojenie sú v audite. Majiteľ môže mať viac nádob. Každá nádoba má aj **číslo čipu**: jedno číslo patrí iba jednej nádobe a nádobu bez čísla čipu nejde majiteľovi priradiť. Občan vidí čísla čipov svojich nádob na stránke Odpady a v exporte svojich údajov. Import vážení (CSV, API) zatiaľ pracuje s číslom nádoby; či firma posiela číslo nádoby alebo čipu, sa preveruje.

**Nádoby a poplatky** (*Administrácia → Nádoby a poplatky*, admin a zamestnanec):
- *Platitelia*: vyhľadávanie podľa mena, obchodného mena, IČO, čísla domu, ulice, čísla nádoby alebo čipu (aj starého) a tlačidlo *Nový platiteľ* (najprv sa vyberie typ, formulár ukáže príslušné polia). Kliknutím sa otvorí **karta platiteľa**: úprava údajov, spárované kontá (s e-mailom) a spárovanie ďalšieho konta, nádoby s veľkosťou, číslom čipu, počtom vývozov, hmotnosťou a sumou, vypočítaná suma za rok, zaplatená suma a preplatok alebo nedoplatok.
- Nádobu pridá (číslo nádoby + číslo čipu + veľkosť 110, 120, 240 alebo 1100 l), zmení jej veľkosť alebo ju odoberie admin aj zamestnanec. **Čip vymieňa iba admin.** Chýbajúce číslo čipu je označené *nezadané*.
- Číslo čipu: písmená, číslice a pomlčka, 3 – 40 znakov; medzery sa pri uložení odstránia. Formát od firmy zatiaľ nepoznáme, kontrola je preto voľná. Priamo v políčku sa zadáva iba prvý čip nádoby; existujúci čip sa mení len výmenou.
- **Výmena čipu** (stratený, poškodený alebo iný dôvod, voliteľná poznámka): tlačidlo *Vymeniť čip* pri nádobe. Nádoba ostáva tá istá, takže váženia, poplatky, platby aj priradenie k majiteľovi sa nemenia. Starý čip sa zapíše do *Histórie čipov* a je **natrvalo zablokovaný**: nedá sa priradiť žiadnej nádobe (ani pri dôvode *iný*, napr. preklep). Históriu vidí admin aj zamestnanec na karte majiteľa; občan ju má v exporte svojich údajov.
- *Zaplatená suma za rok* (preddavok, ktorý majiteľ obci zaplatil): zadáva admin aj zamestnanec. Kým sa nenapoja platby (fáza 2), zadáva sa ručne.
- *Ceny na rok*: manipulácia s nádobou za jeden vývoz zvlášť pre 110, 120, 240 a 1100 l, správa čipu za nádobu na rok, cena za kg a nepovinný ročný paušál (raz za platiteľa). Zadáva admin aj zamestnanec. Ceny majú **tri kategórie** (občan, podnikateľ – FO, firma – PO); pri podnikateľoch je predvolene *Rovnaké ako pre občanov* a vlastné ceny sa použijú až po zrušení tohto zaškrtnutia.
- *Všetky nádoby* (admin aj zamestnanec): vyhľadávanie podľa čísla nádoby, čísla čipu (aj starého, vymeneného), mena alebo čísla domu majiteľa; kliknutím na meno sa otvorí karta majiteľa.
- Každá zmena cien, platieb, nádob, majiteľov a spárovaní sa zapíše do auditu.

**Dočasný výpočet** (kým obec nedodá vzorec): za každú nádobu *počet vývozov × cena za manipuláciu podľa veľkosti + ročný poplatok za čip*, k tomu *odvážené kg × cena za kg* a raz za rok prípadný *ročný paušál*; ceny sa berú podľa kategórie platiteľa. Vývoz = jedno váženie nádoby. Nádoba bez veľkosti má manipuláciu 0 € a je označená. Rozdiel *vypočítaná suma − zaplatené*: kladný = nedoplatok, záporný = preplatok. Celý výpočet je vo funkcii `computeFee()` v [lib/waste-fees.js](lib/waste-fees.js); nový vzorec nahradí iba ju. Sumy sa počítajú v celých centoch (ceny s presnosťou na desaťtisícinu eura) a zaokrúhľujú sa po nádobách. Výpočet sa robí podľa súčasného priradenia nádob; občan na stránke vidí upozornenie, že ide o orientačnú sumu a záväznú určuje obec podľa VZN.

**Nahratie CSV** (admin, zamestnanec, starosta a zástupca starostu):
- Excel: *Uložiť ako → CSV (oddelené bodkočiarkou)*. Prvý riadok: `datum;cislo_nadoby;druh;hmotnost_kg`; vzor je na `/files/odpady-vzor.csv` a v administrácii.
- Prijme UTF-8 aj windows-1250 (štandard Excelu v slovenskom Windows), oddeľovač `;`, `,` alebo tabulátor, dátum `1. 12. 2026` alebo `2026-12-01`, desatinnú čiarku. Druh aj ako kód odpadu (napr. 200301).
- Voľba *Iba skontrolovať* ukáže, čo by sa stalo, a nič neuloží. Chybné riadky sa odmietnu s číslom riadka a dôvodom, ostatné sa uložia.
- Rovnaká nádoba + deň + druh sa prepíše, takže opätovné nahratie toho istého súboru nič nezdvojí. Nové čísla nádob sa založia samy. Každé nahratie je v histórii aj v audite. Limit 5 MB a 100 000 riadkov.

**Príprava na API firmy:** CSV aj API vedú do tej istej funkcie `importRecords()` v [lib/waste.js](lib/waste.js).
- Ak firma bude posielať údaje sama: nastavte `WASTE_INGEST_TOKEN` v `.env`. Firma potom posiela `POST /api/waste/ingest` s hlavičkou `Authorization: Bearer <token>` a telom `{ "records": [{ "date": "2026-12-01", "bin": "RU-0042", "type": "komunalny", "kg": 23.4 }] }`. Bez tokenu endpoint neexistuje (404).
- Ak firma ponúkne vlastné API na sťahovanie: doplní sa iba prevodník, ktorý jej údaje prevedie na tieto záznamy a zavolá `importRecords()`.

**Ukážkové údaje:** pri `SEED_DEMO=1` sa raz vytvorí 140 nádob (RU-0001 až RU-0140) s váženiami od 1. 1. 2025 po dnešok, veľkosti nádob, ukážkové čísla čipov (DEMO-0001 až DEMO-0140), ukážkové ceny na každý rok a zaplatené sumy. Nádoby RU-0042 (120 l) a RU-0043 (240 l) patria ukážkovému majiteľovi Ján Ukážkový (Ruskov 42, Hlavná), spárovanému s kontom `obcan@ruskov.local`. Pri aktualizácii staršej databázy sa z každého konta s nádobou alebo platbou vytvorí majiteľ (meno sa rozdelí pri prvej medzere, adresu treba doplniť) a rovno sa s kontom spáruje.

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
- [ ] `.env`: `NODE_ENV=production`, `PUBLIC_ORIGIN=https://…`, `SEED_DEMO=0`, `BACKUP_MIRROR_DIR`, `BACKUP_ENCRYPTION_KEY` a `FILES_ENCRYPTION_KEY` (oba kľúče uložiť aj mimo servera).
- [ ] Spúšťať ako systemd služba pod neprivilegovaným používateľom, `data/` s právami 700.
- [ ] Tretia kópia záloh mimo budovy (napr. `rclone sync` do EÚ cloudu s nemennými objektmi).
- [ ] Doplniť skutočné kontakty na zamestnancov (Administrácia → Kontakty, fotky so súhlasom), GDPR text a vyhlásenie o prístupnosti.
- [ ] E-mailové potvrdenia a SMS pre telefonicky objednaných (SMS brána).
- [ ] `VAPID_SUBJECT=mailto:podatelna@…` (kontakt pre push služby).
- [ ] Antivírusová kontrola nahratých súborov (tlačivá k službám, prílohy podaní), napr. ClamAV.
- [ ] Penetračný test pred spustením. Prihlásenie cez eID (slovensko.sk) pre e-podania.
- [ ] Škálovanie: pri väčšej záťaži SQLite → PostgreSQL a dokumenty → S3-kompatibilné úložisko (API sa nemení), viac inštancií za load balancerom a relácie v DB.
