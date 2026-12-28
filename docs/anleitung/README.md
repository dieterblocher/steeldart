# Anleitungen (PDF)

Fünf Anleitungen für den Turniertag, als HTML geschrieben und mit Chrome headless zu PDF gedruckt:

| PDF | Für wen |
| --- | --- |
| [Anleitung-Teilnehmer.pdf](pdf/Anleitung-Teilnehmer.pdf) | Spieler: Ablauf, Modus, Tabelle, Finalrunden, Tablet, Handy-Ansicht |
| [Anleitung-Schiri.pdf](pdf/Anleitung-Schiri.pdf) | Schiris am Board-Tablet: jeder Knopf, Los oder Ausbullen, Korrekturen, Shootout, Notfall |
| [Anleitung-Board-Geraete.pdf](pdf/Anleitung-Board-Geraete.pdf) | Wer die Board-Tablets einrichtet: iPad und Android Schritt für Schritt, Display, Geführter Zugriff/Anheften, Gerätetausch, Fehlersuche, Checkliste |
| [Anleitung-Turnierleitung.pdf](pdf/Anleitung-Turnierleitung.pdf) | Turnierleitung und Helfer: Admin-Bereich Schritt für Schritt, Sonderfälle, Spickzettel |
| [Anleitung-Installation.pdf](pdf/Anleitung-Installation.pdf) | Selbst betreiben mit Docker unter Windows (WSL 2) und Linux, HTTP ohne SSL |

Die PDFs stecken auch im Docker-Image und sind unter `/anleitung/Anleitung-<Name>.pdf` erreichbar; im Admin verlinkt (oben „Anleitung“ = Turnierleitung, Einstellungen → „Anleitungen (PDF)“ alle fünf).

Quellen: `teilnehmer.html`, `schiri.html`, `turnierleitung.html`, `installation.html`, `geraete.html`, gemeinsames Layout `anleitung.css` (A4, Schriften aus `public/fonts`). Bilder in `img/`.

## Neu erzeugen

Nach Änderungen an der Oberfläche die Screenshots und danach die PDFs neu erzeugen. Node gibt es nur per Docker, Chrome läuft auf dem Rechner (Port 9333).

```bash
# 1. Frischer Testserver nur für die Bilder (DEMO=1, eigenes Datenverzeichnis – das Skript löscht dort alle Turnierdaten!)
docker run -d --name steeldart-doku -p 8095:8080 -v "$PWD":/app:ro -w /app -v /tmp/doku-data:/data \
  -e DATA_DIR=/data -e DEMO=1 -e ADMIN_PASSWORD=doku -e LEITUNG_PASSWORD=leitung \
  -e PUBLIC_URL=http://192.168.178.50 -e TZ=Europe/Berlin node:22-alpine node src/server.js

# 2. Headless-Chrome (oder chromium --headless) mit Debug-Port
chrome-headless-shell --remote-debugging-port=9333 --no-sandbox about:blank &

# 3. Screenshots (spielt einen Turniertag mit erfundenen Namen durch, ~2 min)
docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD":/repo -w /repo node:22-alpine \
  node docs/anleitung/tools/screenshots.mjs http://127.0.0.1:8095 doku

# 4. PDFs (alle oder einzelne: teilnehmer schiri turnierleitung installation geraete)
docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD":/repo -w /repo -e HOST_DIR="$PWD" \
  node:22-alpine node docs/anleitung/tools/pdf.mjs

docker rm -f steeldart-doku
```

Hinweise:
- Die Auslosung ist zufällig, deshalb heißen die Spieler in den Bildern bei jedem Lauf anders. Bildunterschriften nennen keine Namen aus dem Zufall (feste Namen nur bei Spielerliste und Spielplan-Suche „Bettina“).
- Die Nummern im Knopf-Bild der Schiri-Anleitung sind in Prozent über `img/tablet-finish-vorschlag.png` gelegt (Tablet 800 × 1220). Ändert sich das Tablet-Layout, die Positionen in `schiri.html` prüfen.
- Seitenzahlen und Fußzeile kommen aus `@page` in CSS (Chrome ≥ 131).
