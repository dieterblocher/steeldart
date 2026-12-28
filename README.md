# Steeldart-Turnierverwaltung – SpVgg Leidringen

Web-App für das Open-Steeldart-Turnier: Spieler und Check-in, Auslosung, **Scoring-Tablet an jedem Board**, Live-Tabelle und Turnierbäume, Beamer mit Dartscheiben und LED-Matrix. Läuft als **ein Docker-Container** lokal im Sportheim. Sie braucht keine Datenbank, nur ein Volume für die Daten, und läuft auch ohne Internet weiter – fällt die Leitung im Sportheim aus, geht das Turnier im WLAN weiter.

| Seite | Adresse | Für wen |
| --- | --- | --- |
| Live | `/` | Zuschauer auf dem Handy: Boards mit Live-Stand, Tabelle (Antippen zeigt die Begegnungen), Spielplan mit Namenssuche, Turnierbäume |
| Admin / Turnierleitung | `/admin` | Spieler, Check-in, Auslosung, Ergebnisse, Aufrufe, Schiris, Stechen, Beamer-Steuerung, Einstellungen (Passwort, siehe [Rollen](#rollen)) |
| Board-Tablet | `/b/<code>` | Tablet am Board: Begrüßung, Los, Scoring Pfeil für Pfeil durch den Schiri, freies Spiel |
| Training | `/training` | Für alle, auch zu Hause: Dart-Zähler wie am Board (301/501/701, Single/Double Out, bis Best of 7), ohne Anmeldung, läuft nur im Browser und hat nichts mit dem Turnier zu tun |
| Infoscreen (Beamer) | `/infoscreen` (alt: `/beamer`) | Leinwand 1920 × 1080: Boards mit Dartscheibe (Standard), Turnierbäume, QR-Code zur Zuschauerseite, Auslosungs-Animation. Doppelklick = Vollbild |
| QR-Codes | `/qr` | Druckvorlage: ein Blatt je Board (zum Einrichten der Tablets) und eins für die Zuschauer |
| Lauftext | `/ticker`, `/api/ticker.txt`, `/api/ticker.json` | Laufschrift für einen zweiten Bildschirm bzw. reiner Text für Fremdgeräte |
| API-Doku | `/api/docs` | Swagger-Oberfläche für alle Endpunkte |

## Start

In der `docker-compose.yml` die Passwörter und die Adresse setzen:

```yaml
ADMIN_PASSWORD: "…"     # Rolle Admin
LEITUNG_PASSWORD: "…"   # Rolle Turnierleitung (leer = nur Admin)
PUBLIC_URL: "http://192.168.10.10"   # Adresse des Servers, steckt in den QR-Codes
```

```bash
docker compose up -d --build
```

Danach `http://<server-ip>/admin` öffnen. Der Server braucht eine **feste IP** im Sportheim-WLAN, sonst stimmen die gedruckten QR-Codes nicht mehr.

- **Öffentliches Image** für alle: `ghcr.io/dieterblocher/steeldart:latest` (oder eine feste Version). Ohne Login, z. B. in der `docker-compose.yml` statt `build: .` die Zeile `image: ghcr.io/dieterblocher/steeldart:latest`.
- **Ohne `ADMIN_PASSWORD`** erzeugt der Server beim ersten Start ein zufälliges Admin-Passwort, schreibt es ins Log (`docker logs …`) und merkt es sich in `data/admin-passwort.txt`.
- **HTTPS** (im Sportheim vorgesehen): über einen Reverse-Proxy wie Traefik vor dem Container. Dann hält die Board-Seite das Tablet-Display selbst wach (Wake-Lock); `PUBLIC_URL` auf die `https://`-Adresse setzen.
- **Hinter einem Proxy** (z. B. Traefik): die echte Adresse im Admin unter Einstellungen → „Öffentliche Adresse“ eintragen oder als `PUBLIC_URL`. Sonst liest der Server `X-Forwarded-Proto`/`X-Forwarded-Host`.
- **Ohne Docker:** `ADMIN_PASSWORD=geheim node src/server.js` (Node ≥ 18, keine Abhängigkeiten).
- **Ausprobieren:** mit `DEMO=1` starten und unter Einstellungen → Turnier das Häkchen „Testmodus“ setzen. Dann kann der Admin ein Demo-Turnier anlegen und Spiele per Bot simulieren lassen (Admin-Reiter Spielbetrieb oder `/api/docs`). Nie im Turnierbetrieb.

## Nur das Training nach außen

Soll von außen nur `/training` erreichbar sein (z. B. `darts-training.io.spvgg-leidringen.de`), das Turnier aber nicht, gibt es zwei Wege – in beiden Fällen sind `/admin`, `/infoscreen`, `/b/…`, die Live-Seite und die gesamte API für diesen Namen gesperrt (404), `/` leitet auf `/training`:

- **Eigener Container** (empfohlen, strikt getrennt): dasselbe Image mit `TRAINING_ONLY=1`, ohne Daten-Volume und ohne Passwörter. Läuft Traefik auf einem anderen Rechner, braucht er einen eigenen Host-Port (z. B. `8081:8080`); im selben Docker-Netzwerk wie Traefik nicht.
- **Ein Container:** beim Turnier-Container `TRAINING_HOSTS=darts-training.io.spvgg-leidringen.de` (mehrere durch Komma). Anfragen an diesen Namen (`Host` bzw. `X-Forwarded-Host` von Traefik) sehen nur das Training, alle anderen Namen das volle Turnier. Kein zusätzlicher Port nötig.

Healthcheck in beiden Fällen: `/healthz`.

## Board-Tablets einrichten

Pro Board ein Tablet (iPad/Safari oder Android/Chrome) im Hochformat:

1. Mit der Kamera den Board-QR-Code von `/qr` scannen und die Seite „Zum Home-Bildschirm“ hinzufügen (Vollbild).
2. Display auf „nie ausschalten“ stellen (iPad: Automatische Sperre „Nie“), Ladekabel anschließen.
3. **Die Board-QR-Codes nicht aushängen.** Aushängen nur den Zuschauer-QR.

**Ein Gerät pro Board:** Das erste Gerät, das die Board-Seite öffnet, ist gekoppelt; andere Geräte sehen nur einen Hinweis. Fällt ein Tablet aus: Admin → Board-Kachel → **„Gerät freigeben“** – das Board bekommt dabei einen neuen Code –, dann mit dem Ersatzgerät den QR-Code aus der Board-Kachel scannen (oder nach 3 Minuten Inaktivität am Ersatzgerät „übernehmen“). Der Admin-Reiter Spielbetrieb zeigt je Board „Tablet gekoppelt · IP … · aktiv vor …“ (IP hinter Traefik aus `X-Forwarded-For`).


## Anleitungen (PDF)

Für Teilnehmer, Schiris, Turnierleitung, zum Einrichten der Board-Geräte (iPad/Android) und zur Installation (Windows/Linux mit Docker): [docs/anleitung/](docs/anleitung/README.md).

## Ablauf am Turniertag

Kurzfassung des Turniertags:

1. **Spieler** anlegen (ein Name pro Zeile) und am Tag **einchecken**. Bei ungerader Zahl jemanden aus dem Orga-Team als **Ersatz** eintragen: spielt die Vorrunde mit, zählt nicht in der Tabelle. Ohne Ersatz gibt es ein Freilos (2:0, Scoredifferenz 0).
2. **Auslosen & Vorrunde starten**: zufällige Startnummern, 3 Spiele je Spieler, Runde 1 ist 1–N, 2–(N−1) …, keine Doppelbegegnungen. Danach für die ersten Spiele die **Schiris** eintragen (Board-Kachel im Reiter Spielbetrieb).
3. **Spiele werden automatisch aufgerufen**, sobald ein Board und beide Spieler frei sind (abschaltbar, dann von Hand). **Schiri** ist der Verlierer des vorigen Spiels an diesem Board. Fehlt er, wird die Kachel gelb und die Turnierleitung setzt jemanden.
4. **Am Board**: beide Spieler tippen „OK“, das Tablet lost den Anwurf aus (der Schiri kann per Antippen umentscheiden), dann tippt der Schiri jeden Pfeil. Leg-Ende, Bust und Restpunkte rechnet das Tablet. Am Schluss **bestätigen beide Spieler das Ergebnis** („Ergebnis stimmt“), dann wird gewertet und das nächste Spiel aufgerufen. Notfalls „nur Ergebnis“ mit Resten pro Leg.
5. **Finalrunden erzeugen**, wenn die Vorrunde fertig ist. Sind Spieler an der Grenze (Platz 32/33 bzw. 16/17) in allen drei Kriterien gleich, gibt es vorher ein **Stechen** (3 Pfeile, Reiter „Tabelle“).
   - **Champions Finale:** 32 Spieler ab 40 Teilnehmern, sonst 16, als Setzbaum (Platz 1 und 2 frühestens im Finale). Best of 3, Finale Best of 5, Spiel um Platz 3.
   - **Rising Stars Finale:** 16 Plätze, Shootout 5 × 3 Pfeile. Mehr als 16 → Vorqualifikation, weniger → Freilose für die Besten.
6. Nach dem Finale zeigt der Beamer das Siegertreppchen.

**Tabelle:** Siege, Legdifferenz, Scoredifferenz, dann Startnummer (bzw. Stechen an der Grenze). Die Scoredifferenz kommt aus den **Restpunkten** der verlorenen Legs. Bei 501 ist die Differenz der geworfenen Punkte genau die Differenz dieser Reste.

**Korrekturen:** Die Turnierleitung kann jedes Ergebnis ändern (Dialog mit einer Zeile pro Leg) oder löschen. Tabelle und Bäume rechnen sofort neu, betroffene spätere Spiele werden wieder offen.

## Beamer

Der Beamer zeigt **standardmäßig die Boards**: je Board eine Kachel mit Rest, Average und Legs beider Spieler, wer dran ist, die gerade getippten Pfeile auf einer Dartscheibe, Finish-Weg, Schiri und am Ende den Sieger. Bei einer **180** leuchtet der Rahmen der Kachel in wechselnden Farben, und eine große „180“ kommt aus dem Bull und fliegt aus dem Bild.

Der Admin-Reiter **Infoscreen** ist wie der LED-Matrix-Reiter in Schritten aufgebaut: oben, was gerade läuft, dann **1 · Was zeigt der Infoscreen?**, **2 · Ton**, **3 · Durchsage**, darunter **Sounds**. Unter 1 stellt die Turnierleitung um (Anzeige, „Welche Boards“, „Auslosung noch einmal zeigen“):
- **Boards** – alle oder einzelne (z. B. nur das Finale). 1 Board füllt den ganzen Beamer, 2 stehen nebeneinander, mehr im Raster.
- **Champions** / **Rising Stars** – der jeweilige Turnierbaum (sobald die Finalrunden stehen).
- **QR-Code** – groß der QR-Code zur Zuschauerseite (Live-Stände aufs Handy).

Automatisch: vor der Auslosung die Begrüßung mit Zuschauer-QR, beim Auslosen eine Animation (Startnummern werden gezogen, ca. 1 Minute; mehrere Beamer laufen synchron), nach dem Turnier Siegertreppchen und Bäume im Wechsel. Offene Seiten laden sich nach einem Update selbst neu. Bei Spielende regnet Konfetti über der Kachel des Siegers.

### Ton und Durchsagen

Der Beamer-Rechner kann Sounds abspielen und ansagen (Sprachausgabe des Browsers, deutsch). Ton gibt es nur an Geräten, an denen oben rechts der **Lautsprecher** eingeschaltet ist (bleibt gespeichert; `/infoscreen?ton=1` schaltet ihn auch ein). Browser spielen Ton erst nach einem Klick auf die Seite – blinkt „Klicken für Ton“, einmal klicken. Im Kiosk-Modus geht es ohne Klick mit der Chrome-Option `--autoplay-policy=no-user-gesture-required`.

Oben im Reiter Infoscreen steht unter **Verbunden** jeder offene Infoscreen mit IP und Ton-Zustand am Gerät: **Ton bereit** (grün), **wartet auf Klick** (gelb – am Infoscreen einmal klicken) oder **Lautsprecher aus**. Kann kein offener Infoscreen Ton abspielen, warnt Schritt 2.

Unter **2 · Ton** schaltet die Turnierleitung zentral (Anlässe gruppiert: bei Würfen, Spielende, Ansagen):
- **An/Aus** – alles
- **180**, **Bull-Finish**, **High Finish** (ab 100), **Matchdarts** (Spieler kann mit einem Finish das Spiel gewinnen, einmal je Leg), **Bust** (bei Rest ab 60), **Spielende** (Gong + Siegername), **Turniersieg** – jeweils einzeln
- **Aufrufe** – „Board 3. Nicole Lehmann gegen Simon Berger. Schiri: …“
- **Erinnerung** – nach 3 und 6 Minuten, solange am Tablet noch niemand bestätigt hat
- **Durchsage** – Durchsagen sprechen (die LED-Matrix per Häkchen ist davon unabhängig)
- **Auslosung** – Startnummern und Namen werden angesagt (die Animation dauert dann ca. 85 s bei 48 Spielern)

**3 · Durchsage:** Text eingeben, „Ansagen“ – alle Beamer mit Ton sprechen ihn, auf Wunsch läuft er auch einmal über die LED-Matrix.

**Eigene Sounds:** im Admin-Reiter **Infoscreen**, Kasten „Sounds“: je Anlass „MP3 hochladen“ (höchstens 1 MB), ▶ probehören (jede Datei und auch den eingebauten Ersatzton), ✕ löschen. Die Dateien liegen in `data/sounds/` und überleben ein neues Image; offene Infoscreens übernehmen sie sofort. Alternativ MP3s nach `public/sounds/` legen (stecken dann im Image; hochgeladene gelten für denselben Anlass vorrangig). Name = Anlass (`180`, `bull`, `highfinish`, `matchdart`, `bust`, `sieg`, `sieger`, `aufruf`), Varianten als `180-2.mp3` usw. (zufällige Auswahl). Fehlt eine Datei, erzeugt der Browser einen Ersatzton. Siehe `public/sounds/LIESMICH.txt`.

**Caller am Tablet:** Knopf „Ansage“ unten am Board-Tablet (pro Gerät, Standard aus) – das Tablet sagt nach jeder Aufnahme leise nur die Punktzahl an („100“, ohne Treffer „0“, beim Überwerfen „Überworfen“; im Shootout die Summe), keine Namen und keinen Rest. Sprachausgabe des Tablets (iPad: eingebaute deutsche Stimme; Android: deutsches Sprachpaket der Google-Sprachausgabe herunterladen, damit es ohne Internet geht).

## Rollen

| Rolle | Anmeldung | Darf |
| --- | --- | --- |
| **Admin** | `ADMIN_PASSWORD` | alles: Einstellungen, Adresse, LED, Board-Codes, Sicherung einspielen, Zurücksetzen, Testmodus |
| **Turnierleitung** | `LEITUNG_PASSWORD` | Turnierbetrieb: Spieler, Check-in, Auslosung, Ergebnisse, Aufrufe, Schiris, Stechen, Tablets freigeben, Beamer, Lauftext, Sicherung herunterladen |
| **Zuschauer** | keine | Live-Seite und Beamer |

Das Passwort bestimmt die Rolle.

## LED-Matrix (MagicMatrix)

**Einrichten** (Admin → Reiter LED-Matrix → „Verbindung“, nur Admin): „LED-Matrix ansteuern“ und die IP-Adresse der MagicMatrix – sonst nichts.

**Bedienen** (Admin-Reiter **LED-Matrix**, auch Turnierleitung), oben Status und was gerade läuft, dann drei Schritte:
1. **Was zeigt die Matrix?** – „▶ Lauftext“, eine **Animation** (SpVgg: Wappen, Scheibe, Pfeile, pumpende 180 · Bull-Zoom: Flug ins Bull, dann Wappen · Pfeil: nagelt den Turniernamen fest · Käse: „dr Käs“ mit dem Rising Star, vorher „dr Käs!“ · Sieger: Pokal, Feuerwerk, Turniersieger, vorher „Wer wird es?“) oder **nur ein Effekt** (Raumfahrer, Feuer, Plasma, Sterne, Matrix-Regen). Wirkt sofort und bleibt, bis man etwas anderes wählt.
2. **Lauftext** – Inhalt (eigene Nachricht / Aufrufe / Ergebnisse einzeln an oder aus, gilt auch für `/ticker`), eigene Nachricht, Farbe, Hintergrund hinter dem Text. Ist abgeblendet, solange eine Animation läuft.
3. **Automatisch** – **Finale live** (an/aus): während des Champions-Finales Namen, Legs und Restpunkte groß, Pfeil für den, der wirft, bei jeder 180 die pumpende 180; hat Vorrang. Beim Start der App läuft **SpVgg**, steht der Rising Star fest **Käse**, 15 Sekunden nach dem Finale **Sieger**.

Darunter **Verbindung**: Status und „Test senden“; An/Aus und IP-Adresse nur für den Admin. Die Animationen brauchen die aktuelle Matrix-Firmware. Startet die Matrix neu (Strom weg), schickt der Server Lauftext bzw. Animation von selbst wieder hin. Durchsagen (Reiter Infoscreen) können per Häkchen einmal über die LED-Matrix laufen.

Der Server schickt den Lauftext per `POST /api/text`, ein neuer Text kommt erst nach einem kompletten Durchlauf. Gedankenstriche und typografische Anführungszeichen werden ersetzt (Firmware kann nur Latin-1, Umlaute gehen).

- **Achtung:** Das WLAN ist in der Firmware fest einkompiliert (`credentials.ini`). Für das Sportheim die Matrix mit dem Sportheim-WLAN neu flashen (OTA, Hostname `MagicMatrix`).

## Daten und Sicherung

- Alles liegt in `data/state.json`, jede Änderung wird sofort geschrieben. Hochgeladene Sounds liegen in `data/sounds/`, ein eigenes Logo (Admin → Einstellungen → Turnier → Logo) als `data/logo.*` (beides nicht in der Sicherung zum Herunterladen). Alle 5 Minuten kommt eine Kopie nach `data/backups/` (die letzten 40 bleiben).
- Im Admin: „Sicherung herunterladen“ (auch Turnierleitung) bzw. „einspielen“ (nur Admin). Die Board-Codes stecken in der Sicherung, ein Umzug auf einen anderen Server ist so möglich.
- **Zurücksetzen** (nur Admin, Einstellungen → Sicherung): „Finalrunden verwerfen“ (zurück vor „Finalrunden erzeugen“), „Vorrunde verwerfen“ (zurück vor die Auslosung, Spielerliste bleibt), „Turnierdaten löschen“ (auch alle Spieler, für ein neues Turnier). Einstellungen und Board-Codes bleiben in allen drei Fällen erhalten.

## Technik

Bewusst ohne Abhängigkeiten und ohne Build-Schritt: Node.js-Standardbibliothek, JSON-Datei, Vanilla-JS, Live-Updates per Server-Sent Events (alle Tabs eines Browsers teilen sich eine Verbindung).

- `src/logic.js` – Turnierlogik: Paarungen, Tabelle, Stechen, Bäume, Board-Zuteilung, Schiri-Regel, Live-Stand. Gespeichert werden nur Eingaben, alles andere wird berechnet, deshalb wirken Korrekturen automatisch auf spätere Runden.
- `src/scoring.js` – 501 Double-Out, Single Out (freies Spiel), Shootout, Finish-Vorschläge. Läuft im Server und im Browser.
- `src/server.js` – HTTP-Server, Rollen (`src/roles.js`), Board-Tokens, Live-Ereignisse, Backups, MagicMatrix.
- `src/openapi.js` – Beschreibung für `/api/docs` · `src/demo.js` – Wurf-Bot für Testmodus und Simulation.
- `public/` – Oberflächen. Schriften Redwing, Varta und Kaushan Script (SIL OFL), Swagger UI (Apache 2.0) – Lizenzen liegen bei. Das Vereinswappen (`public/img/logo.png`) gehört der SpVgg Leidringen; eigenes Logo im Admin unter Einstellungen → Turnier.
- **Tests:** `npm test` – Scoring-Tests und Simulation kompletter Turniere mit 20 bis 64 Spielern über die Tablet-Logik (Schiri-Regeln, Korrekturen, Stechen, Rollen).


## Lizenz

MIT – siehe [LICENSE](LICENSE). © 2026 Dieter Blocher. Frei nutzbar für eigene Turniere, auch verändert; ohne Gewähr.
