'use strict';
// OpenAPI-Beschreibung der Turnier-API (für /api/docs mit Swagger UI).
// Admin-Endpunkte: Login-Cookie, HTTP Basic (Benutzer beliebig, Passwort = ADMIN_PASSWORD) oder Bearer = ADMIN_PASSWORD.

const { ADMIN_ONLY, LEITUNG_SETTINGS } = require('./roles');

const ok = { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/Ok' } } } };
const errors = {
  400: { description: 'Fehler (Meldung in `error`)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  401: { description: 'Nicht angemeldet', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
};
const body = (schema, example) => ({ required: true, content: { 'application/json': { schema, ...(example ? { example } : {}) } } });
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });

// POST /api/admin/<action>
const action = (name, tag, summary, description, schema, example, response) => ({
  [`/api/admin/${name}`]: {
    post: {
      tags: [tag], summary: summary + (ADMIN_ONLY.has(name) ? ' (nur Admin)' : ''), description, operationId: name,
      ...(schema ? { requestBody: body(schema, example) } : {}),
      responses: { 200: response || ok, ...errors },
    },
  },
});

const matchId = str('Spiel-ID, z. B. `g12` (Vorrunde), `cf0-3` (Champions), `rs-p3`, `rsq2`');
const legRests = { type: 'array', description: 'Rest beider Spieler am Ende jedes Legs (Sieger 0), z. B. [[0,23],[12,0],[0,20]]', items: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 } };

function spec(base, demo) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Steeldart-Turnierverwaltung SpVgg Leidringen',
      version: '1.0.0',
      description: [
        'API der Turnierverwaltung. Anmeldung oben rechts über **Authorize**: bei *basicAuth* einen beliebigen Benutzer und das Passwort eintragen (oder *bearerAuth* mit dem Passwort). Das Passwort bestimmt die **Rolle**:',
        '',
        '- **Admin** (`ADMIN_PASSWORD`): alles.',
        `- **Turnierleitung** (\`LEITUNG_PASSWORD\`): Turnierbetrieb – alles außer den mit *(nur Admin)* markierten Endpunkten; bei \`settings\` nur ${[...LEITUNG_SETTINGS].map((k) => '`' + k + '`').join(', ')}.`,
        '- **Zuschauer**: ohne Anmeldung, nur die Endpunkte unter *Öffentlich*.',
        '',
        demo ? '**Testmodus ist aktiv** (`DEMO=1`): Unter *Testmodus* lassen sich Turniere anlegen und Spiele simulieren.' : 'Der Testmodus ist aus. Die Endpunkte unter *Testmodus* antworten mit einem Fehler (Server mit `DEMO=1` starten).',
        '',
        'Typischer Ablauf zum Ausprobieren: `demoSetup` (z. B. 48 Spieler) → `demoPlay` mit `mode: group` → `GET /api/state` (Tabelle) → `finals` → `demoPlay` mit `mode: all`.',
      ].join('\n'),
    },
    servers: [{ url: base }],
    tags: [
      { name: 'Testmodus', description: 'Nur mit `DEMO=1`: Demo-Turnier anlegen, Spiele per Wurf-Bot simulieren' },
      { name: 'Turnierleitung', description: 'Admin-Aktionen (Passwort nötig)' },
      { name: 'Board-Tablet', description: 'Eingaben vom Tablet am Board, adressiert über den Board-Token aus dem QR-Code' },
      { name: 'Öffentlich', description: 'Ohne Anmeldung' },
    ],
    security: [{ basicAuth: [] }, { bearerAuth: [] }],
    components: {
      securitySchemes: {
        basicAuth: { type: 'http', scheme: 'basic', description: 'Benutzer beliebig, Passwort = ADMIN_PASSWORD' },
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Token = ADMIN_PASSWORD' },
      },
      schemas: {
        Ok: obj({ ok: bool('immer true') }),
        Error: obj({ error: str('Meldung auf Deutsch') }),
        LegsResult: obj({
          legsA: int('Legs Spieler A'), legsB: int('Legs Spieler B'),
          restA: int('Summe der Reste von A in seinen verlorenen Legs'), restB: int('Summe der Reste von B in seinen verlorenen Legs'),
          legRests,
        }, ['legsA', 'legsB']),
        ShootoutResult: obj({ scoreA: int('Summe A (0–900)'), scoreB: int('Summe B (0–900)') }, ['scoreA', 'scoreB']),
        Dart: { type: 'array', description: '[Zahl, Faktor]: Zahl 1–20 oder 25, Faktor 1/2/3 (Bull nur 1/2); [0,0] = Miss', items: { type: 'integer' }, minItems: 2, maxItems: 2, example: [20, 3] },
      },
    },
    paths: {
      // ---------- Testmodus ----------
      ...action('demoSetup', 'Testmodus', 'Demo-Turnier anlegen und auslosen',
        'Löscht den aktuellen Stand (Board-Tokens und Einstellungen bleiben), legt `players` Spieler mit erfundenen Namen an, lost aus und ruft die ersten Spiele auf (Schiri „Orga-Team“). Optional `subs` Ersatzspieler (außer Wertung).',
        obj({ players: int('Anzahl Spieler (4–64)', { default: 48 }), subs: int('Ersatzspieler (0–2)', { default: 0 }) }), { players: 48, subs: 0 },
        { description: 'Angelegt', content: { 'application/json': { schema: obj({ players: int(''), subs: int(''), matches: int('Vorrundenspiele') }) } } }),
      ...action('demoPlay', 'Testmodus', 'Spiele simulieren',
        'Spielt aufgerufene Spiele mit einem Laien-Bot Pfeil für Pfeil über die Tablet-Logik zu Ende (vollständige Daten: Reste pro Leg, Anwurf, Average). `mode`: `one`, `ten`, `count` (mit `count`), `group` (bis die Vorrunde fertig ist), `all` (bis Turnierende – erzeugt auch die Finalrunden und wirft ein nötiges Stechen).',
        obj({ mode: str('Umfang', { enum: ['one', 'ten', 'count', 'group', 'all'] }), count: int('Anzahl bei mode=count') }, ['mode']), { mode: 'group' },
        { description: 'Simuliert', content: { 'application/json': { schema: obj({ played: int('Anzahl gespielter Spiele') }) } } }),

      // ---------- Turnierleitung ----------
      '/api/admin/state': {
        get: { tags: ['Turnierleitung'], summary: 'Kompletter Stand für die Turnierleitung', description: 'Wie `/api/state`, zusätzlich Einstellungen, Board-Tokens, Check-in, Meldungen und Details fertiger Spiele.', operationId: 'adminState', responses: { 200: { description: 'Stand', content: { 'application/json': { schema: { type: 'object' } } } }, ...errors } },
      },
      '/api/admin/export': {
        get: { tags: ['Turnierleitung'], summary: 'Sicherung herunterladen (state.json)', operationId: 'export', responses: { 200: { description: 'Sicherung', content: { 'application/json': { schema: { type: 'object' } } } }, ...errors } },
      },
      ...action('addPlayers', 'Turnierleitung', 'Spieler hinzufügen', 'Ein Name pro Zeile. Doppelte Namen werden ignoriert. Nur vor der Auslosung (außer `lateEntry`).',
        obj({ names: str('Namen, durch Zeilenumbruch getrennt'), checkedIn: bool('gleich eingecheckt') }, ['names']), { names: 'Max Mustermann\nErika Musterfrau', checkedIn: true },
        { description: 'OK', content: { 'application/json': { schema: obj({ added: int('Anzahl neu') }) } } }),
      ...action('updatePlayer', 'Turnierleitung', 'Spieler ändern (Name, Check-in, Ersatz)', 'Check-in und Ersatz nur vor der Auslosung.',
        obj({ id: str('Spieler-ID'), name: str('neuer Name'), checkedIn: bool(''), sub: bool('Ersatzspieler (außer Wertung)') }, ['id'])),
      ...action('deletePlayer', 'Turnierleitung', 'Spieler löschen', 'Nur vor der Auslosung.', obj({ id: str('Spieler-ID') }, ['id'])),
      ...action('checkInAll', 'Turnierleitung', 'Alle ein- oder auschecken', null, obj({ value: bool('true = einchecken') }, ['value'])),
      ...action('draw', 'Turnierleitung', 'Auslosen & Vorrunde starten', 'Zufällige Startnummern, alle Vorrundenspiele per Circle-Methode.', null),
      ...action('announce', 'Turnierleitung', 'Durchsage', 'Beamer mit eingeschaltetem Ton sprechen den Text (Sprachausgabe des Browsers); mit led=true läuft er zusätzlich einmal über die LED-Matrix.',
        obj({ text: str('Text der Durchsage'), led: bool('auch auf die LED-Matrix') }, ['text']), { text: 'In 10 Minuten geht es mit den Finalrunden weiter.', led: true }),
      ...action('matrixCreative', 'Turnierleitung', 'LED-Matrix: Animation statt Text', 'spvgg = Wappen, Scheibe, Pfeile, 180; bull = Flug ins Bull, dann Wappen; pin = Pfeil pinnt den Turniernamen fest; kaese = Käselaib mit „Rising Star: Name“ (startet auch von selbst, sobald der Rising-Star-Sieger feststeht); sieger = Pokal, Feuerwerk, „Turniersieger: Name“ (startet von selbst 15 s nach dem Finale); ip = Startbild der Matrix (ctorfab.com, Uhrzeit, IP). Läuft das Champions-Finale live (Einstellung matrixFinale), kommt die Animation erst danach.',
        obj({ animation: { type: 'string', enum: ['spvgg', 'bull', 'pin', 'kaese', 'sieger', 'ip', 'galactic', 'fire', 'plasma', 'stars', 'rain'] } }, ['animation']), { animation: 'bull' }),
      ...action('matrixResume', 'Turnierleitung', 'LED-Matrix: zurück zum Lauftext', null, null),
      ...action('replayDraw', 'Turnierleitung', 'Auslosung auf dem Beamer zeigen', 'Spielt die Animation der Auslosung (Startnummern, erste Runde) auf dem Beamer noch einmal ab.', null),
      ...action('finals', 'Turnierleitung', 'Finalrunden erzeugen', 'Nur wenn alle Vorrundenspiele fertig sind und ein Stechen an der Grenze entschieden ist.', null),
      ...action('tiebreak', 'Turnierleitung', 'Stechen-Durchgang eintragen', 'Punkte (3 Pfeile, 0–180) für alle Spieler, die laut `tie.next` in `/api/state` gerade stechen.',
        obj({ scores: { type: 'object', additionalProperties: { type: 'integer' }, description: 'Spieler-ID → Punkte' } }, ['scores']), { scores: { p12: 60, p31: 45 } }),
      ...action('tiebreakReset', 'Turnierleitung', 'Stechen zurücksetzen', 'Nur vor den Finalrunden.', null),
      ...action('result', 'Turnierleitung', 'Ergebnis eintragen oder ändern', 'Legs-Spiele mit `legsA/legsB/restA/restB` (optional `legRests`), Shootout mit `scoreA/scoreB`.',
        { allOf: [obj({ matchId }, ['matchId']), { oneOf: [{ $ref: '#/components/schemas/LegsResult' }, { $ref: '#/components/schemas/ShootoutResult' }] }] },
        { matchId: 'g12', legsA: 2, legsB: 1, restA: 12, restB: 43, legRests: [[0, 23], [12, 0], [0, 20]] }),
      ...action('clear', 'Turnierleitung', 'Ergebnis löschen', null, obj({ matchId }, ['matchId'])),
      ...action('call', 'Turnierleitung', 'Spiel auf ein Board aufrufen', null, obj({ matchId, board: int('Board-Nummer') }, ['matchId', 'board'])),
      ...action('uncall', 'Turnierleitung', 'Aufruf zurücknehmen', null, obj({ matchId }, ['matchId'])),
      ...action('setSchiri', 'Turnierleitung', 'Schiri eines laufenden Spiels setzen', '`playerId` für einen Spieler, `name` für einen Helfer ohne Spielerliste, beides leer = kein Schiri.',
        obj({ matchId, playerId: str('Spieler-ID'), name: str('freier Name, z. B. „Orga-Team“') }, ['matchId']), { matchId: 'g12', name: 'Orga-Team' }),
      ...action('soundUpload', 'Turnierleitung', 'Sound hochladen', 'MP3 (höchstens 1 MB) für einen Anlass; gespeichert in data/sounds als <anlass>.mp3 bzw. <anlass>-2.mp3 … Hochgeladene Sounds gelten vor denen im Image. Offene Infoscreens laden die Liste sofort neu.',
        obj({ kind: str('Anlass', { enum: ['180', 'bull', 'highfinish', 'matchdart', 'bust', 'sieg', 'sieger', 'aufruf'] }), data: str('MP3-Datei als Base64') }, ['kind', 'data'])),
      ...action('soundDelete', 'Turnierleitung', 'Hochgeladenen Sound löschen', 'Nur Dateien aus data/sounds; Sounds im Image bleiben.', obj({ file: str('Dateiname, z. B. 180-2.mp3') }, ['file'])),
      ...action('logoUpload', 'Turnierleitung', 'Eigenes Logo hochladen', 'PNG, JPG, WebP oder SVG (ohne Skripte), höchstens 1 MB, Base64 in `data`. Ersetzt das Vereinswappen überall (/logo: Kopfzeilen, Infoscreen, Tablets, QR-Blätter); gespeichert als data/logo.<typ>. Offene Seiten tauschen es sofort aus.', obj({ data: str('Bilddatei als Base64') }, ['data'])),
      ...action('logoReset', 'Turnierleitung', 'Standardlogo wiederherstellen', 'Löscht das hochgeladene Logo.', null),
      ...action('releaseBoard', 'Turnierleitung', 'Tablet eines Boards freigeben', 'Nur ein Gerät darf ein Board bedienen. Hiermit wird die Kopplung gelöst und das Board bekommt sofort einen neuen Code (alte Adresse und gedruckter QR-Code gelten nicht mehr). Das nächste Gerät, das die neue Adresse öffnet, übernimmt – der QR-Code steht in der Board-Kachel im Admin.', obj({ board: int('Board-Nummer') }, ['board'])),
      ...action('resetLive', 'Turnierleitung', 'Scoring eines laufenden Spiels zurücksetzen', 'OK der Spieler, Los und Aufnahmen werden gelöscht.', obj({ matchId }, ['matchId'])),
      ...action('confirm', 'Turnierleitung', 'Meldung freigeben', 'Nur bei `requireConfirm`.', obj({ matchId }, ['matchId'])),
      ...action('reject', 'Turnierleitung', 'Meldung verwerfen', null, obj({ matchId }, ['matchId'])),
      ...action('settings', 'Turnierleitung', 'Einstellungen ändern', `Nur die mitgeschickten Felder werden geändert. Die Turnierleitung darf nur ${[...LEITUNG_SETTINGS].join(', ')} ändern, alles andere nur der Admin.`,
        obj({
          name: str('Turniername'), boards: int('Anzahl Boards (1–32)'), groupRounds: int('Vorrundenspiele je Spieler (nur vor der Auslosung)'),
          championsSize: int('0 = automatisch, sonst 8/16/32/64'), requireConfirm: bool('Meldungen erst nach Freigabe'), autoCall: bool('Spiele automatisch aufrufen'),
          tickerMessage: str('eigene Lauftext-Nachricht'), beamerSeconds: int('Sekunden je Ansicht auf dem Beamer nach Turnierende (Siegertreppchen, Bäume)'),
          beamerMode: str('Beamer-Ansicht: Boards (Standard), Turnierbaum Champions/Rising Stars oder QR-Code zur Zuschauerseite', { enum: ['boards', 'cf', 'rs', 'qr'] }), beamerBoards: { type: 'array', items: { type: 'integer' }, description: 'Boards, die der Beamer zeigt (leer = alle), z. B. [1] fürs Finale' }, ton: obj({ an: bool('Ton am Beamer insgesamt'), s180: bool('180'), bull: bool('Finish auf Bull'), highfinish: bool('Finish ab 100'), matchdart: bool('Matchdarts'), bust: bool('Bust bei Rest ab 60'), sieg: bool('Spielende mit Siegername'), sieger: bool('Turniersieg'), aufrufe: bool('Board-Aufrufe per Sprachausgabe'), erinnerung: bool('Erinnerung nach 3 und 6 min ohne Start'), auslosung: bool('Namen bei der Auslosung ansagen (Animation dauert länger)'), durchsage: bool('Durchsagen sprechen') }), publicUrl: str('öffentliche Adresse für QR-Codes (leer = PUBLIC_URL bzw. Proxy-Header)'),
          tickerParts: obj({ nachricht: bool('eigene Nachricht'), aufrufe: bool('Board-Aufrufe'), ergebnisse: bool('letzte Ergebnisse') }), matrixEnabled: bool('LED-Matrix ansteuern'), matrixUrl: str('Adresse der MagicMatrix'), matrixColor: str('auto oder #RRGGBB'), matrixBg: str('none/fire/plasma/stars/rain/galactic'), matrixFinale: bool('Champions-Finale live auf der LED-Matrix'),
        }), { autoCall: true, tickerMessage: 'Die Küche hat geöffnet' }),
      ...action('regenTokens', 'Turnierleitung', 'Board-Tokens neu erzeugen', 'Alte QR-Codes werden ungültig.', null),
      ...action('resetFinals', 'Turnierleitung', 'Finalrunden verwerfen', null, null),
      ...action('resetGroup', 'Turnierleitung', 'Vorrunde verwerfen', 'Spieler bleiben erhalten.', null),
      ...action('resetAll', 'Turnierleitung', 'Turnierdaten löschen', 'Löscht alle Turnierdaten (Spieler, Spiele, Ergebnisse, Protokoll). Einstellungen und Board-Tokens bleiben erhalten.', null),
      ...action('importState', 'Turnierleitung', 'Sicherung einspielen', null, obj({ state: { type: 'object', description: 'Inhalt einer Sicherung (state.json)' } }, ['state'])),

      // ---------- Board-Tablet ----------
      '/api/board/{token}': {
        get: {
          tags: ['Board-Tablet'], summary: 'Was gerade am Board läuft', security: [], operationId: 'board',
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' }, description: 'Board-Token (aus `/api/admin/state` → `boardTokens`)' }],
          responses: { 200: { description: 'Board, aktuelles Spiel, Live-Rohdaten (Los, Aufnahmen, seq)', content: { 'application/json': { schema: { type: 'object' } } } }, 404: errors[400] },
        },
      },
      '/api/board/{token}/claim': {
        post: {
          tags: ['Board-Tablet'], summary: 'Board mit diesem Gerät übernehmen', security: [], operationId: 'boardClaim',
          description: 'Nur möglich, wenn kein Gerät gekoppelt ist oder das gekoppelte 3 Minuten nicht aktiv war (sonst 423).',
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: body(obj({ device: str('Gerätekennung') }, ['device'])),
          responses: { 200: ok, 423: { description: 'anderes Gerät noch aktiv' } },
        },
      },
      '/api/board/{token}/live': {
        post: {
          tags: ['Board-Tablet'], summary: 'Eingabe vom Tablet', security: [], operationId: 'boardLive',
          description: '`seq` muss dem aktuellen Stand entsprechen (aus `GET /api/board/{token}` → `live.seq`), sonst 409. `op`: `ok` (mit `who`), `draw` (Los), `starter` (Schiri überstimmt das Los, mit `who`), `visit` (mit `darts`), `undo`, `endok` (Spieler `who` bestätigt das Endergebnis; bestätigen beide, wird gewertet), `finish` (nur nach beiden Bestätigungen), `manual` (Notfall-Ergebnis wie bei `result`).',
          parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: body(obj({
            matchId, seq: int('erwartete Sequenznummer'), op: str('Aktion', { enum: ['ok', 'draw', 'starter', 'visit', 'undo', 'endok', 'finish', 'manual'] }),
            device: str('Gerätekennung des Tablets (optional; ohne keine Gerätesperre)'), who: str('a oder b', { enum: ['a', 'b'] }), darts: { type: 'array', items: { $ref: '#/components/schemas/Dart' }, minItems: 1, maxItems: 3 },
          }, ['matchId', 'seq', 'op']), { matchId: 'g12', seq: 3, op: 'visit', darts: [[20, 3], [20, 1], [5, 1]] }),
          responses: { 200: { description: 'OK', content: { 'application/json': { schema: obj({ ok: bool(''), seq: int('neue Sequenznummer'), finished: bool('Spiel gewertet') }) } } }, 409: { description: 'Stand hat sich geändert – neu laden' }, 400: errors[400] },
        },
      },

      // ---------- Öffentlich ----------
      '/api/state': { get: { tags: ['Öffentlich'], summary: 'Öffentlicher Stand', description: 'Spieler, Vorrunde, Finalrunden (berechnet), Tabelle, Stechen (`tie`), Live-Stände, Lauftext.', security: [], operationId: 'state', responses: { 200: { description: 'Stand', content: { 'application/json': { schema: { type: 'object' } } } } } } },
      '/api/clientlog': { post: { tags: ['Öffentlich'], summary: 'Browser-Fehler melden', description: 'Die Board-Seite meldet JavaScript-Fehler (z. B. auf älteren Tablets) mit Browser-Kennung; der Server schreibt sie ins Log (höchstens 30 pro Minute, gekürzt).', security: [], operationId: 'clientlog', requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { page: { type: 'string' }, msg: { type: 'string' }, ua: { type: 'string' } } } } } }, responses: { 200: { description: 'ok' } } } },
      '/api/screen': { post: { tags: ['Öffentlich'], summary: 'Infoscreen meldet sich', description: 'Jeder offene Infoscreen meldet alle 10 s seinen Ton-Zustand am Gerät (aus = Lautsprecher-Knopf aus, klick = Browser wartet auf einen Klick, bereit = kann Ton abspielen); gone=true beim Schließen. Ohne Meldung seit 25 s gilt er als geschlossen. Der Admin zeigt die Liste mit IP.', security: [], operationId: 'screen',
        requestBody: body(obj({ id: str('zufällige Kennung des Browser-Tabs'), ton: str('Ton-Zustand', { enum: ['aus', 'klick', 'bereit'] }), gone: bool('Tab wird geschlossen') }, ['id']), { id: 'k3j9x0a1bq', ton: 'bereit' }), responses: { 200: ok } } },
      '/api/sounds': { get: { tags: ['Öffentlich'], summary: 'Eigene Sounds', description: 'Hochgeladene MP3s (data/sounds) und die im Image (public/sounds); Name = Anlass, z. B. 180.mp3, 180-2.mp3, bust.mp3. Gibt es für einen Anlass hochgeladene, gelten nur diese. Fehlt eine, erzeugt der Infoscreen einen Ersatzton.', security: [], operationId: 'sounds', responses: { 200: { description: 'Dateien', content: { 'application/json': { schema: obj({ files: { type: 'array', items: { type: 'string' } } }) } } } } } },
      '/api/ticker.json': { get: { tags: ['Öffentlich'], summary: 'Lauftext als JSON', security: [], operationId: 'tickerJson', responses: { 200: { description: 'Lauftext', content: { 'application/json': { schema: obj({ text: str(''), rev: int('') }) } } } } } },
      '/api/ticker.txt': { get: { tags: ['Öffentlich'], summary: 'Lauftext als Text', security: [], operationId: 'tickerTxt', responses: { 200: { description: 'Lauftext', content: { 'text/plain': { schema: { type: 'string' } } } } } } },
      '/api/login': {
        post: { tags: ['Öffentlich'], summary: 'Anmelden (setzt das Admin-Cookie)', security: [], operationId: 'login', requestBody: body(obj({ password: str('ADMIN_PASSWORD') }, ['password'])), responses: { 200: ok, 401: errors[401] } },
      },
    },
  };
}

module.exports = { spec };
