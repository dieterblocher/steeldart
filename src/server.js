'use strict';
// Turnierverwaltung Steeldart – Server ohne externe Abhängigkeiten (Node ≥ 18).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./logic');
const S = require('./scoring');

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
// Rollen (docs/ROLLEN.md): Admin = alles; Turnierleitung = Turnierbetrieb; Zuschauer = ohne Anmeldung
const LEITUNG_PASSWORD = process.env.LEITUNG_PASSWORD || '';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const DEMO = process.env.DEMO === '1'; // Testmodus: Spiele per Knopf simulieren (nie im Turnierbetrieb)
// Nur Training nach außen: TRAINING_ONLY=1 → der ganze Container zeigt nur /training;
// TRAINING_HOSTS=name1,name2 → nur Anfragen an diese Hostnamen sehen nur das Training (Rest wie gewohnt)
const TRAINING_ONLY = process.env.TRAINING_ONLY === '1';
const TRAINING_HOSTS = (process.env.TRAINING_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
const TRAINING_FILES = /^\/static\/(css\/[\w.-]+\.css|js\/(common|scoring)\.js|fonts\/[\w.-]+|img\/[\w.-]+|media\/[\w.-]+)$/;
function trainingOnly(req) {
  if (TRAINING_ONLY) return true;
  if (!TRAINING_HOSTS.length) return false;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
  return TRAINING_HOSTS.includes(host);
}
const PUB = path.join(__dirname, '..', 'public');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const SOUND_DIR = path.join(DATA_DIR, 'sounds'); // hochgeladene Sounds (Admin → Infoscreen), überleben ein neues Image

fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(SOUND_DIR, { recursive: true });
if (TRAINING_ONLY) console.log('NUR TRAINING (TRAINING_ONLY=1): ausgeliefert wird nur /training.');
if (TRAINING_HOSTS.length) console.log(`Nur Training für: ${TRAINING_HOSTS.join(', ')}`);
if (DEMO) console.warn('TESTMODUS aktiv (DEMO=1): Spiele lassen sich im Admin simulieren.');
if (!LEITUNG_PASSWORD) console.warn('Hinweis: LEITUNG_PASSWORD nicht gesetzt – nur Admin-Anmeldung möglich.');
// Ohne ADMIN_PASSWORD kein festes Standardpasswort (das Image ist öffentlich): einmal zufällig erzeugen,
// in DATA_DIR/admin-passwort.txt merken und ins Log schreiben
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (() => {
  const f = path.join(DATA_DIR, 'admin-passwort.txt');
  let pw = '';
  try { pw = fs.readFileSync(f, 'utf8').trim(); } catch { /* noch keins */ }
  if (!pw) { pw = crypto.randomBytes(9).toString('base64url'); fs.writeFileSync(f, pw + '\n', { mode: 0o600 }); }
  console.warn(`WARNUNG: ADMIN_PASSWORD nicht gesetzt – Admin-Passwort ist "${pw}" (steht in ${f}). Besser in docker-compose.yml setzen.`);
  return pw;
})();
if (['bitte-aendern', 'auch-aendern', 'dart'].includes(ADMIN_PASSWORD) || ['bitte-aendern', 'auch-aendern'].includes(LEITUNG_PASSWORD)) console.warn('WARNUNG: Beispiel-Passwort aus der docker-compose.yml aktiv – bitte ändern!');

// ---------- Zustand ----------
let st;
try { st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
catch { st = L.defaultState(); }
st.settings = { ...L.defaultState().settings, ...st.settings };
st.boardTokens = st.boardTokens || {};
st.live = st.live || {};
// frühere Beamer-Ansichten (wechselnd, Tabelle) und Schalter für Lauftext/Einblendungen gibt es nicht mehr
if (!['boards', 'cf', 'rs', 'qr'].includes(st.settings.beamerMode)) st.settings.beamerMode = 'boards';
delete st.settings.beamerFx; delete st.settings.beamerTicker;
st.settings.ton = { ...L.defaultState().settings.ton, ...st.settings.ton };
st.settings.tickerParts = { ...L.defaultState().settings.tickerParts, ...st.settings.tickerParts };
// früherer Sammelschalter „effekte“ → einzelne Anlässe
if ('effekte' in st.settings.ton) { for (const k of ['s180', 'bull', 'highfinish', 'matchdart', 'bust', 'sieg', 'sieger']) st.settings.ton[k] = st.settings.ton.effekte; delete st.settings.ton.effekte; }
st.lastLoser = st.lastLoser || {};
const newToken = () => crypto.randomBytes(6).toString('base64url');
const ensureTokens = () => {
  for (let b = 1; b <= st.settings.boards; b++) if (!st.boardTokens[b]) st.boardTokens[b] = newToken();
};
ensureTokens();
let rev = 1, lastBackup = 0;

function save() {
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, STATE_FILE);
  // Backup nach Zeit: beim Scoring ist jede Aufnahme eine Änderung
  if (Date.now() - lastBackup > 5 * 60e3) {
    lastBackup = Date.now();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(STATE_FILE, path.join(BACKUP_DIR, `state-${stamp}.json`));
    const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort();
    files.slice(0, Math.max(0, files.length - 40)).forEach((f) => fs.unlinkSync(path.join(BACKUP_DIR, f)));
  }
}

// ---------- Versionskennung der ausgelieferten Seiten ----------
// Ändert sich eine Datei (neues Image bzw. in der Vorschau direkt), laden sich offene Seiten selbst neu.
function computeBuild() {
  const h = crypto.createHash('sha1');
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else { const s = fs.statSync(f); h.update(`${f}:${s.size}:${s.mtimeMs}\n`); }
    }
  };
  try { walk(PUB); const s = fs.statSync(path.join(__dirname, 'scoring.js')); h.update(`scoring:${s.size}:${s.mtimeMs}`); } catch { /* egal */ }
  return h.digest('hex').slice(0, 12);
}
let BUILD = computeBuild();
// Stand des Images (Git-Commit und -Datum beim Bauen, siehe Dockerfile); ohne Angabe „dev“
const VERSION = process.env.APP_VERSION || 'dev', VERSION_DATE = process.env.APP_DATE || '';
setInterval(() => {
  const b = computeBuild();
  if (b === BUILD) return;
  BUILD = b;
  const msg = `event: version\ndata: ${BUILD}\n\n`;
  for (const c of clients) c.write(msg);
}, 10000);

let pendingBroadcast = null;
function changed() {
  try { L.autoAssign(st); } catch (e) { console.error(e); }
  save();
  broadcast();
}
// Nur neu laden lassen (ohne Speichern), z. B. wenn sich ein Infoscreen an- oder abmeldet
function broadcast() {
  rev++;
  // Viele Aufnahmen kurz hintereinander → ein Event (schont die Zuschauer-Handys)
  if (pendingBroadcast) return;
  pendingBroadcast = setTimeout(() => {
    pendingBroadcast = null;
    const msg = `event: update\ndata: ${rev}\n\n`;
    for (const res of clients) res.write(msg);
  }, 300);
}
save();

// ---------- Helfer ----------
const clients = new Set();
const sessions = new Map(); // token -> {exp, role}
const MIME = { '.jpg': 'image/jpeg', '.webp': 'image/webp', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.otf': 'font/otf', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf' };

function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(data);
}
const ok = (res, body = { ok: true }) => send(res, 200, body);
const fail = (res, msg, code = 400) => send(res, code, { error: msg });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 5e6) { reject(new Error('Zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Ungültiges JSON')); } });
  });
}

function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((c) => { const i = c.indexOf('='); if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); });
  return out;
}
// API-Zugriff ohne Cookie (Swagger, curl): HTTP Basic (Benutzer beliebig) oder Bearer, jeweils mit dem Passwort der Rolle
function passwordFromHeader(req) {
  const h = req.headers.authorization || '';
  if (/^Bearer /i.test(h)) return h.slice(7).trim();
  if (/^Basic /i.test(h)) { const d = Buffer.from(h.slice(6).trim(), 'base64').toString('utf8'); return d.slice(d.indexOf(':') + 1); }
  return null;
}
const same = (pw, ref) => { const a = Buffer.from(String(pw)), e = Buffer.from(ref); return a.length === e.length && crypto.timingSafeEqual(a, e); };
// Passwort → Rolle ('admin' | 'leitung' | null)
function roleForPassword(pw) {
  if (same(pw, ADMIN_PASSWORD)) return 'admin';
  if (LEITUNG_PASSWORD && same(pw, LEITUNG_PASSWORD)) return 'leitung';
  return null;
}

function roleOf(req) {
  const pw = passwordFromHeader(req);
  if (pw != null) return roleForPassword(pw);
  const t = cookies(req).adm;
  const sess = t && sessions.get(t);
  if (!sess || sess.exp < Date.now()) return null;
  sess.exp = Date.now() + 12 * 3600e3;
  return sess.role;
}

const { allowed } = require('./roles');

// Anleitungen als PDF (docs/anleitung/pdf, im Image unter demselben Pfad) – unter /anleitung/<Datei>.pdf
const ANLEITUNG_DIR = path.join(__dirname, '..', 'docs', 'anleitung', 'pdf');
function anleitungen() {
  try { return fs.readdirSync(ANLEITUNG_DIR).filter((f) => /^Anleitung-[\w-]+\.pdf$/.test(f)).sort(); } catch { return []; }
}

function serveFile(res, rel, root = PUB) {
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root)) return fail(res, 'Nicht gefunden', 404);
  fs.readFile(file, (err, data) => {
    if (err) return fail(res, 'Nicht gefunden', 404);
    const ext = path.extname(file);
    const cache = /\.(otf|ttf|woff2|png|ico)$/.test(ext) ? 'public, max-age=86400' : 'no-cache';
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(data);
  });
}

function boardByToken(token) {
  const e = Object.entries(st.boardTokens).find(([, t]) => t === token);
  return e && Number(e[0]) <= st.settings.boards ? Number(e[0]) : null;
}

function matchOnBoard(board, view) {
  const g = view.group.find((m) => m.status === 'called' && m.board === board);
  if (g) return { ...g, stage: 'Vorrunde', label: `Vorrunde · Runde ${g.round} · Spiel ${g.num}`, kind: 'legs', target: 2 };
  const f = view.finals.find((m) => m.board === board && !m.winner);
  if (f) return { ...f, stage: f.treeLabel, label: `${f.treeLabel} · ${f.roundName}${f.third ? '' : ' · ' + f.short}` };
  return null;
}

// Rohdaten fürs Tablet: Los und Aufnahmen, den Stand rechnet das Tablet mit scoring.js selbst
function liveRaw(m) {
  const l = m && st.live[m.id];
  if (!l || l.a !== (m.a && m.a.id) || l.b !== (m.b && m.b.id)) return null;
  return { ok: l.ok, starter: l.starter, visits: l.visits, endOk: l.endOk || { a: false, b: false }, seq: l.seq, schiri: L.schiriName(st, l.schiri), manual: !!l.manual };
}

// Nur ein Gerät bedient ein Board: Jedes Tablet schickt eine zufällige Gerätekennung mit. Das erste Gerät ist
// gekoppelt; andere sehen einen Hinweis und dürfen nichts eingeben. Nach 3 min Inaktivität darf ein anderes
// Gerät übernehmen, sofort nur über „Gerät freigeben“ im Admin. Ohne Kennung (API, Skripte) keine Sperre.
const boardLocks = new Map(); // board -> {id, at}
let clientLogs = []; // Zeitpunkte der letzten Browser-Fehlermeldungen (/api/clientlog, höchstens 30/min)
// Offene Infoscreens: id -> {ton: 'aus'|'klick'|'bereit', ip, at, since}; ohne Meldung seit 25 s gelten sie als geschlossen
const screens = new Map();
const SCREEN_STALE_MS = 25e3;
setInterval(() => {
  let gone = false;
  for (const [id, x] of screens) if (Date.now() - x.at > SCREEN_STALE_MS) { screens.delete(id); gone = true; }
  if (gone) broadcast();
}, 5000);
const LOCK_STALE_MS = 3 * 60e3;
// IP-Adresse des Geräts (hinter Traefik aus X-Forwarded-For, sonst die Verbindung); fürs Admin bei gekoppelten Tablets
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
function lockCheck(board, device, ip) {
  if (!device) return { ok: true };
  const l = boardLocks.get(board), now = Date.now();
  if (!l) { boardLocks.set(board, { id: device, at: now, ip }); return { ok: true, mine: true }; }
  if (l.id === device) { l.at = now; if (ip) l.ip = ip; return { ok: true, mine: true }; }
  return { ok: false, mine: false, stale: now - l.at > LOCK_STALE_MS };
}
const lockedMsg = { error: 'Dieses Board wird schon von einem anderen Gerät bedient.', locked: true };

// Ergebnis vom Board werten (bzw. bei requireConfirm zur Freigabe ablegen)
function boardResult(m, board, clean) {
  if (st.settings.requireConfirm) {
    const rep = { ...clean, board, at: Date.now() };
    const g = st.group.find((x) => x.id === m.id);
    if (g) g.reported = rep; else { st.finals.reports = st.finals.reports || {}; st.finals.reports[m.id] = rep; }
    return { pending: true };
  }
  L.applyResult(st, m.id, clean, `board${board}`);
  return {};
}

// Öffentliche Adresse (QR-Codes, API-Doku): Einstellung im Admin > PUBLIC_URL > Proxy-Header > Host
function baseUrl(req) {
  if (st.settings.publicUrl) return st.settings.publicUrl;
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host).split(',')[0].trim();
  return `${proto}://${host}`;
}

// ---------- Eigene Sounds ----------
// <anlass>.mp3 bzw. Varianten <anlass>-2.mp3 … aus public/sounds (im Image) und data/sounds (hochgeladen).
// Gibt es für einen Anlass hochgeladene Dateien, gelten nur diese.
const SOUND_KINDS = ['180', 'bull', 'highfinish', 'matchdart', 'bust', 'sieg', 'sieger', 'aufruf'];
const SOUND_RE = /^([a-z0-9]+)(-[\w]+)?\.mp3$/i;
const SOUND_MAX = 1024 * 1024;
function soundList() {
  const read = (dir, src) => { try { return fs.readdirSync(dir).filter((f) => SOUND_RE.test(f)).sort().map((f) => ({ file: f, kind: f.match(SOUND_RE)[1].toLowerCase(), src, size: fs.statSync(path.join(dir, f)).size })); } catch { return []; } };
  const up = read(SOUND_DIR, 'upload'), img = read(path.join(PUB, 'sounds'), 'image');
  const upKinds = new Set(up.map((x) => x.kind));
  return [...up, ...img.filter((x) => !upKinds.has(x.kind) && !up.some((u) => u.file === x.file))];
}
// ---------- Eigenes Logo ----------
// Admin → Einstellungen → Logo: liegt als data/logo.<png|jpg|webp|svg> und ersetzt public/img/logo.png überall,
// wo /logo verwendet wird (früher /static/img/logo.png – das hatten Browser 1 Tag gecacht, deshalb neue Adresse) (Kopfzeilen, Infoscreen, Tablets, QR-Blätter). Favicons bleiben.
const LOGO_EXT = ['png', 'jpg', 'webp', 'svg'];
const LOGO_MAX = 1024 * 1024;
function logoFile() {
  for (const e of LOGO_EXT) { const f = path.join(DATA_DIR, 'logo.' + e); if (fs.existsSync(f)) return f; }
  return null;
}
function logoInfo() {
  const f = logoFile();
  if (!f) return { custom: false };
  const s = fs.statSync(f);
  return { custom: true, type: path.extname(f).slice(1), size: s.size, at: s.mtimeMs };
}
function logoType(buf) {
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const head = buf.slice(0, 2000).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'svg';
  return null;
}
function serveLogo(res) {
  // ohne langes Caching, damit ein neues Logo sofort überall ankommt
  const f = logoFile() || path.join(PUB, 'img', 'logo.png');
  fs.readFile(f, (err, data) => {
    if (err) return fail(res, 'Nicht gefunden', 404);
    const ext = path.extname(f);
    const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    // SVG darf keine Skripte ausführen, auch wenn man es direkt im Browser öffnet
    if (ext === '.svg') h['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";
    res.writeHead(200, h); res.end(data);
  });
}
function logoChanged() {
  const msg = `event: logo\ndata: ${Date.now()}\n\n`;
  for (const c of clients) c.write(msg);
}

function soundsChanged() {
  const msg = `event: sounds\ndata: ${Date.now()}\n\n`;
  for (const c of clients) c.write(msg);
}

// ---------- Admin-Aktionen ----------
const actions = {
  settings(b) {
    const s = st.settings;
    if (b.name != null) s.name = String(b.name).slice(0, 120);
    if (b.boards != null) { const n = Math.max(1, Math.min(32, Number(b.boards) | 0)); s.boards = n; ensureTokens(); }
    if (b.groupRounds != null) { if (st.phase !== 'setup') throw new Error('Rundenzahl nur vor der Auslosung änderbar.'); s.groupRounds = Math.max(1, Math.min(10, Number(b.groupRounds) | 0)); }
    if (b.championsSize != null) { if (st.finals) throw new Error('Finalrunden sind schon erzeugt.'); s.championsSize = [0, 8, 16, 32, 64].includes(Number(b.championsSize)) ? Number(b.championsSize) : 0; }
    if (b.requireConfirm != null) s.requireConfirm = !!b.requireConfirm;
    if (b.autoCall != null) s.autoCall = !!b.autoCall;
    if (b.tickerMessage != null) s.tickerMessage = String(b.tickerMessage).slice(0, 300);
    if (b.beamerSeconds != null) s.beamerSeconds = Math.max(5, Math.min(120, Number(b.beamerSeconds) | 0));
    if (b.testMode != null) { if (b.testMode && !DEMO) throw new Error('Testmodus ist auf diesem Server nicht erlaubt (Container ohne DEMO=1).'); s.testMode = !!b.testMode; }
    if (b.beamerMode != null) s.beamerMode = ['boards', 'cf', 'rs', 'qr'].includes(b.beamerMode) ? b.beamerMode : 'boards';
    if (b.tickerParts && typeof b.tickerParts === 'object') for (const k of Object.keys(s.tickerParts)) if (b.tickerParts[k] != null) s.tickerParts[k] = !!b.tickerParts[k];
    if (b.ton && typeof b.ton === 'object') for (const k of Object.keys(s.ton)) if (b.ton[k] != null) s.ton[k] = !!b.ton[k];
    if (b.beamerBoards != null) {
      const list = Array.isArray(b.beamerBoards) ? b.beamerBoards.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 32) : [];
      s.beamerBoards = [...new Set(list)].sort((x, y) => x - y);
    }
    if (b.publicUrl != null) {
      const u = String(b.publicUrl).trim().replace(/\/+$/, '');
      if (u && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(u)) throw new Error('Adresse bitte mit http:// oder https:// angeben, z. B. https://turnier.example.de');
      s.publicUrl = u.slice(0, 200);
    }
    if (b.matrixEnabled != null) s.matrixEnabled = !!b.matrixEnabled;
    if (b.matrixUrl != null) s.matrixUrl = String(b.matrixUrl).trim().replace(/\/$/, '').slice(0, 200);
    if (b.matrixColor != null) s.matrixColor = /^(auto|#[0-9a-fA-F]{6})$/.test(b.matrixColor) ? b.matrixColor : 'auto';
    if (b.matrixFinale != null) s.matrixFinale = !!b.matrixFinale;
    if (b.matrixBg != null) s.matrixBg = ['none', 'fire', 'plasma', 'stars', 'rain', 'galactic'].includes(b.matrixBg) ? b.matrixBg : 'none';
    // Bedienung der Laufschrift wirkt sofort (sonst erst nach dem laufenden Durchlauf)
    if (['matrixEnabled', 'matrixUrl', 'matrixColor', 'matrixBg', 'tickerMessage', 'tickerParts', 'matrixFinale'].some((k) => b[k] != null)) {
      matrix.lastSent = null; matrix.nextAt = 0;
      setImmediate(() => matrix.tick().catch(() => {}));
    }
  },
  async matrixTest() { return { result: await matrix.send(`${st.settings.name} – Test der LED-Matrix`, true) }; },
  async matrixCreative(b) {
    const animation = MATRIX_ANIMS.includes(b.animation) ? b.animation : 'galactic';
    matrix.paused = animation;
    if (matrix.finaleActive) return { result: 'Finale live läuft – die Animation kommt danach' };
    return { result: await matrix.post('/api/creative', matrix.creativeBody(animation)) };
  },
  async matrixResume() { matrix.paused = false; matrix.lastSent = null; return { result: await matrix.tick(true) }; },
  addPlayers(b) {
    if (st.phase !== 'setup' && !b.lateEntry) throw new Error('Nach der Auslosung können keine Spieler mehr dazukommen.');
    const names = String(b.names || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const existing = new Set(st.players.map((p) => p.name.toLowerCase()));
    let n = 0;
    for (const name of names) {
      if (existing.has(name.toLowerCase())) continue;
      st.players.push({ id: `p${st.seq++}`, name: name.slice(0, 60), checkedIn: !!b.checkedIn, startNr: null, sub: false });
      existing.add(name.toLowerCase()); n++;
    }
    return { added: n };
  },
  updatePlayer(b) {
    const p = st.players.find((x) => x.id === b.id);
    if (!p) throw new Error('Spieler nicht gefunden.');
    if (b.name != null) p.name = String(b.name).trim().slice(0, 60) || p.name;
    if (b.checkedIn != null) { if (st.phase !== 'setup') throw new Error('Check-in ist nach der Auslosung gesperrt.'); p.checkedIn = !!b.checkedIn; }
    if (b.sub != null) { if (st.phase !== 'setup') throw new Error('Nur vor der Auslosung.'); p.sub = !!b.sub; }
  },
  deletePlayer(b) {
    if (st.phase !== 'setup') throw new Error('Nach der Auslosung nicht mehr möglich.');
    st.players = st.players.filter((x) => x.id !== b.id);
  },
  checkInAll(b) { if (st.phase !== 'setup') throw new Error('Nur vor der Auslosung.'); st.players.forEach((p) => { p.checkedIn = !!b.value; }); },
  draw() {
    if (st.phase !== 'setup' && st.group.some((m) => m.result && !m.result.bye)) throw new Error('Es gibt schon Ergebnisse. Erst „Vorrunde zurücksetzen“.');
    L.drawAndCreateGroup(st);
    L.logResult(st, 'Die Vorrunde ist ausgelost – viel Erfolg!');
  },
  // Durchsage: Beamer mit Ton sprechen sie, auf Wunsch auch einmal über die Laufschrift
  async announce(b) {
    const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) throw new Error('Bitte einen Text für die Durchsage eingeben.');
    const msg = `event: durchsage\ndata: ${JSON.stringify({ text, at: Date.now() })}\n\n`;
    for (const c of clients) c.write(msg);
    let led = null;
    if (b.led) led = st.settings.matrixEnabled && st.settings.matrixUrl ? await matrix.send('Durchsage: ' + text).then(() => 'ok', (e) => e.message) : 'LED-Matrix ist aus';
    return { result: led ? `Durchsage gesendet · LED-Matrix: ${led}` : 'Durchsage gesendet' };
  },
  replayDraw() { if (!st.group.length) throw new Error('Es wurde noch nicht ausgelost.'); st.drawAt = Date.now(); },
  resetGroup() { st.drawAt = null; st.group = []; st.finals = null; st.phase = 'setup'; st.live = {}; st.lastLoser = {}; st.tiebreak = null; st.players.forEach((p) => { p.startNr = null; }); },
  finals() { L.createFinals(st); L.logResult(st, 'Die Finalrunden stehen fest!'); },
  resetFinals() {
    const gids = new Set(st.group.map((m) => m.id));
    Object.keys(st.live).forEach((id) => { if (!gids.has(id)) delete st.live[id]; });
    st.finals = null; st.phase = 'group';
  },
  setSchiri(b) { L.setSchiri(st, b.matchId, b); },
  tiebreak(b) { L.addTiebreakRound(st, b.scores); },
  tiebreakReset() { if (st.finals) throw new Error('Die Finalrunden sind schon erzeugt.'); st.tiebreak = null; },
  demoPlay(b) {
    if (!DEMO || !st.settings.testMode) throw new Error('Testmodus ist aus (Einstellungen → Turnier → Testmodus).');
    if (!['one', 'ten', 'count', 'group', 'all'].includes(b.mode)) throw new Error('mode: one, ten, count, group oder all');
    return { played: require('./demo').play(st, b.mode, Math.random, b.count) };
  },
  demoSetup(b) {
    if (!DEMO || !st.settings.testMode) throw new Error('Testmodus ist aus (Einstellungen → Turnier → Testmodus).');
    // Neues Demo-Turnier: Board-Codes und alle Einstellungen (Adresse, Beamer, LED, Boards …) bleiben erhalten
    const keep = st.boardTokens, settings = st.settings;
    st = L.defaultState(); st.boardTokens = keep; st.settings = { ...st.settings, ...settings }; ensureTokens();
    return require('./demo').setup(st, b);
  },
  resetLive(b) { L.resetLive(st, b.matchId); },
  result(b) { L.applyResult(st, b.matchId, b, 'admin'); clearReport(b.matchId); },
  clear(b) { L.clearResult(st, b.matchId); },
  confirm(b) {
    const r = getReport(b.matchId);
    if (!r) throw new Error('Keine Meldung vorhanden.');
    L.applyResult(st, b.matchId, r, `board${r.board}`); clearReport(b.matchId);
  },
  reject(b) { clearReport(b.matchId); },
  call(b) { L.callMatch(st, b.matchId, Number(b.board), L.resolveFinals(st)); },
  uncall(b) { L.uncallMatch(st, b.matchId); },
  soundUpload(b) {
    const kind = String(b.kind || '');
    if (!SOUND_KINDS.includes(kind)) throw new Error('Unbekannter Anlass.');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw new Error('Keine Datei.');
    if (buf.length > SOUND_MAX) throw new Error('Datei zu groß (höchstens 1 MB).');
    // MP3: ID3-Kopf oder MPEG-Frame-Sync
    if (!(buf.slice(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) throw new Error('Das ist keine MP3-Datei.');
    const taken = new Set(fs.readdirSync(SOUND_DIR));
    let name = `${kind}.mp3`;
    for (let i = 2; taken.has(name); i++) name = `${kind}-${i}.mp3`;
    fs.writeFileSync(path.join(SOUND_DIR, name), buf);
    soundsChanged();
    return { file: name };
  },
  soundDelete(b) {
    const f = String(b.file || '');
    if (!SOUND_RE.test(f) || !fs.existsSync(path.join(SOUND_DIR, f))) throw new Error('Nur hochgeladene Sounds lassen sich löschen.');
    fs.unlinkSync(path.join(SOUND_DIR, f));
    soundsChanged();
  },
  logoUpload(b) {
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw new Error('Keine Datei.');
    if (buf.length > LOGO_MAX) throw new Error('Datei zu groß (höchstens 1 MB).');
    const type = logoType(buf);
    if (!type) throw new Error('Bitte ein Bild als PNG, JPG, WebP oder SVG.');
    if (type === 'svg' && /<script|\son\w+\s*=|javascript:/i.test(buf.toString('utf8'))) throw new Error('Das SVG enthält Skripte – bitte ein SVG ohne Skripte (oder PNG) verwenden.');
    const tmp = path.join(DATA_DIR, `logo.tmp`);
    fs.writeFileSync(tmp, buf);
    for (const e of LOGO_EXT) fs.rmSync(path.join(DATA_DIR, 'logo.' + e), { force: true });
    fs.renameSync(tmp, path.join(DATA_DIR, 'logo.' + type));
    logoChanged();
    return { type, size: buf.length };
  },
  logoReset() { for (const e of LOGO_EXT) fs.rmSync(path.join(DATA_DIR, 'logo.' + e), { force: true }); logoChanged(); },
  regenTokens() { st.boardTokens = {}; ensureTokens(); boardLocks.clear(); },
  // Gerät freigeben (Issue #5): Kopplung lösen und dem Board sofort einen neuen Code geben – das alte Gerät
  // kommt damit nicht mehr hinein, das neue scannt den QR-Code aus der Board-Kachel im Admin
  releaseBoard(b) {
    const n = Number(b.board);
    boardLocks.delete(n);
    if (st.boardTokens[n]) st.boardTokens[n] = newToken();
  },
  importState(b) {
    if (!b.state || !b.state.settings || !Array.isArray(b.state.players)) throw new Error('Keine gültige Sicherung.');
    const keep = st.boardTokens;
    st = b.state; st.boardTokens = st.boardTokens || keep; ensureTokens();
    st.settings = { ...L.defaultState().settings, ...st.settings }; st.live = st.live || {}; st.lastLoser = st.lastLoser || {};
  },
  // Alles löschen = alle Turnierdaten (Spieler, Spiele, Ergebnisse, Protokoll); Einstellungen und Board-Codes bleiben
  resetAll() { const keep = st.boardTokens, settings = st.settings; st = L.defaultState(); st.boardTokens = keep; st.settings = { ...st.settings, ...settings }; ensureTokens(); },
};

function getReport(id) {
  const g = st.group.find((m) => m.id === id);
  if (g) return g.reported || null;
  return st.finals && st.finals.reports ? st.finals.reports[id] || null : null;
}
function clearReport(id) {
  const g = st.group.find((m) => m.id === id);
  if (g) { g.reported = null; return; }
  if (st.finals && st.finals.reports) delete st.finals.reports[id];
}

// ---------- MagicMatrix-Laufschrift (ESP32, REST-API /api/text) ----------
// Animationen statt Text (Firmware /api/creative); „score“ (Finale live) setzt der Server selbst
const MATRIX_ANIMS = ['spvgg', 'bull', 'pin', 'kaese', 'sieger', 'ip', 'galactic', 'fire', 'plasma', 'stars', 'rain'];
// Firmware kann nur Latin-1 (Umlaute ja, Gedankenstrich/Anführungszeichen nein)
const latin1 = (text) => String(text).replace(/[\u2013\u2014]/g, '-').replace(/[\u201E\u201C\u201D]/g, '"').replace(/[\u2018\u2019\u201A]/g, "'").replace(/[^\x20-\xFF]/g, '');
const matrix = {
  lastSent: null, nextAt: 0, paused: false, lastError: null, lastOk: null, uptime: null,
  finaleActive: false, finaleSent: null, finaleDoneAt: 0, rsWinner: undefined, siegerFor: null,
  // Text zur Animation: „pin“ = Turniername kurz, „kaese“ = Rising Star
  creativeBody(animation) {
    const body = { animation };
    if (animation === 'pin') body.text = latin1((st.settings.name || '').replace(/[-\s]*Turnier.*$/i, '').replace(/-/g, ' ').trim() || 'Open Steeldart');
    if (animation === 'kaese') { const w = L.risingStar(st); body.text = latin1(w ? L.pname(st, w) : ''); }   // ohne Sieger: „dr Käs!“
    if (animation === 'sieger') { const w = L.champion(st); body.text = latin1(w ? L.pname(st, w) : 'Wer wird es?'); }
    return body;
  },
  // Finale live: true, solange der Stand gezeigt wird; 15 s nach Spielende kommt die Sieger-Animation
  async finaleTick() {
    const f = st.settings.matrixFinale === false ? null : L.finaleLive(st);
    let show = !!f;
    if (f && f.done) {
      if (!this.finaleDoneAt) this.finaleDoneAt = Date.now();
      if (Date.now() - this.finaleDoneAt > 15000) {
        show = false;
        const w = L.champion(st);
        if (w && this.siegerFor !== w) { this.siegerFor = w; this.paused = 'sieger'; }   // einmal pro Sieger, danach frei wählbar
      }
    } else this.finaleDoneAt = 0;
    if (!show) {
      if (this.finaleActive) {
        // zurück zu dem, was vorher lief
        this.finaleActive = false; this.finaleSent = null; this.lastSent = null; this.nextAt = 0;
        if (this.paused) await this.post('/api/creative', this.creativeBody(this.paused)).catch(() => {});
      }
      return false;
    }
    this.finaleActive = true;
    const body = { animation: 'score', ...f, a: latin1(f.a), b: latin1(f.b), done: f.done ? 1 : 0 };
    const key = JSON.stringify(body);
    if (key !== this.finaleSent) { await this.post('/api/creative', body); this.finaleSent = key; }
    return true;
  },
  // Rising-Star-Sieger steht neu fest → Käse-Animation
  async kaeseTick() {
    const w = L.risingStar(st);
    if (this.rsWinner === undefined) { this.rsWinner = w; return; }   // Stand beim Start: nicht auslösen
    if (w === this.rsWinner) return;
    this.rsWinner = w;
    if (!w) return;
    this.paused = 'kaese';
    if (!this.finaleActive) await this.post('/api/creative', this.creativeBody('kaese'));
  },
  async post(pathname, body) {
    const base = st.settings.matrixUrl;
    if (!base) throw new Error('Keine Adresse für die LED-Matrix eingetragen.');
    const url = (/^https?:\/\//.test(base) ? base : `http://${base}`) + pathname;
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.lastError = null; this.lastOk = Date.now();
      return 'ok';
    } catch (e) { this.lastError = `${new Date().toLocaleTimeString('de-DE')}: ${e.message}`; throw new Error(`LED-Matrix nicht erreichbar (${e.message})`); }
  },
  send(text, force) {
    const clean = latin1(text);
    const body = { text: clean + '   ', color: st.settings.matrixColor || 'auto', size: 1, bg: st.settings.matrixBg || 'none' };
    return this.post('/api/text', body).then((r) => {
      this.lastSent = text;
      // Jede neue Nachricht startet den Lauftext von vorn: erst nach einem Durchlauf erneuern
      this.nextAt = Date.now() + Math.max(20000, text.length * 9 * 30 + 4000);
      return r;
    });
  },
  async tick(force) {
    if (!st.settings.matrixEnabled || !st.settings.matrixUrl) return 'aus';
    try {
      await this.kaeseTick();
      if (await this.finaleTick()) return 'finale';
    } catch (e) { return e.message; }
    if (this.paused) return 'pausiert';
    const text = L.tickerText(st);
    if (!force && (text === this.lastSent || Date.now() < this.nextAt)) return 'unverändert';
    try {
      // nichts zu zeigen: leerer Text, nur der Hintergrund läuft (Hintergrund „keiner“ = dunkel); lastSent '' = ohne Text
      if (!text) { const r = await this.send(''); this.nextAt = 0; return r; }
      return await this.send(text, force);
    } catch (e) { this.nextAt = Date.now() + 15000; return e.message; }
  },
};
setInterval(() => { matrix.tick().catch(() => {}); }, 5000);
// Beim Start der Anwendung zeigt die Laufschrift die SpVgg-Animation, bis im Admin „Lauftext“ oder eine andere Animation gewählt wird.
// Ist sie noch nicht erreichbar, alle 15 s erneut versuchen.
matrix.paused = 'spvgg';
{ const f = L.finaleLive(st); if (f && f.done) { matrix.finaleDoneAt = 1; matrix.siegerFor = L.champion(st); } }
(async function startAnimation() {
  if (matrix.paused !== 'spvgg') return;               // inzwischen anders gewählt
  if (!st.settings.matrixEnabled || !st.settings.matrixUrl) { setTimeout(startAnimation, 15000); return; }
  try { await matrix.post('/api/creative', matrix.creativeBody('spvgg')); console.log('Laufschrift: SpVgg-Animation gestartet'); }
  catch { setTimeout(startAnimation, 15000); }
})();
// Neustart der Matrix erkennen (Stromausfall, Update): Laufzeit wird kleiner → Lauftext bzw. Animation neu senden,
// sonst stünde bis zur nächsten Textänderung der Standardtext der Firmware da
setInterval(async () => {
  if (!st.settings.matrixEnabled || !st.settings.matrixUrl) { matrix.uptime = null; return; }
  const base = st.settings.matrixUrl;
  try {
    const r = await fetch((/^https?:\/\//.test(base) ? base : `http://${base}`) + '/api/status', { signal: AbortSignal.timeout(4000) });
    const up = (await r.json()).uptime;
    if (typeof up !== 'number') return;
    const restarted = matrix.uptime != null && up < matrix.uptime;
    matrix.uptime = up;
    if (!restarted) return;
    console.log('Laufschrift neu gestartet – sende Inhalt erneut');
    matrix.finaleSent = null;
    if (matrix.paused && !matrix.finaleActive) await matrix.post('/api/creative', matrix.creativeBody(matrix.paused));
    else { matrix.lastSent = null; matrix.nextAt = 0; await matrix.tick(); }
  } catch { /* nicht erreichbar: zeigt tick/lastError */ }
}, 30000);

// ---------- Router ----------
const server = http.createServer(async (req, res) => {
  // Doppelte Schrägstriche (z. B. „…:8080//api/docs“ beim Kopieren) auf die richtige Adresse umleiten.
  // Vor new URL() prüfen: „//api/docs“ würde sonst als Rechnername „api“ gelesen.
  const rawPath = req.url.split('?')[0];
  if (rawPath.includes('//') && req.method === 'GET') {
    res.writeHead(301, { Location: rawPath.replace(/\/{2,}/g, '/') + req.url.slice(rawPath.length) }); return res.end();
  }
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, `ok ${VERSION}${VERSION_DATE ? ' ' + VERSION_DATE : ''}`, 'text/plain; charset=utf-8');
    // Nur-Training: ausschließlich /training und die Dateien, die es braucht – kein Turnier, keine API
    if (trainingOnly(req)) {
      if (req.method !== 'GET') return fail(res, 'Nicht gefunden', 404);
      if (p === '/') { res.writeHead(302, { Location: '/training' }); return res.end(); }
      if (p === '/training' || p === '/training/') return serveFile(res, 'board.html');
      if (p === '/favicon.ico') return serveFile(res, 'img/favicon.ico');
      if (p === '/logo' || p === '/static/img/logo.png') return serveLogo(res);
      if (TRAINING_FILES.test(p)) return p === '/static/js/scoring.js' ? serveFile(res, 'scoring.js', __dirname) : serveFile(res, p.slice(8));
      return fail(res, 'Nicht gefunden', 404);
    }
    // Seiten
    if (req.method === 'GET') {
      if (p === '/') return serveFile(res, 'index.html');
      if (p === '/infoscreen') return serveFile(res, 'infoscreen.html');
      // frühere Adresse des Infoscreens (Lesezeichen, Kiosk-Rechner)
      if (p === '/beamer') { res.writeHead(301, { Location: '/infoscreen' + url.search }); return res.end(); }
      if (p === '/admin') return serveFile(res, 'admin.html');
      if (p === '/qr') return serveFile(res, 'qr.html');
      if (p === '/ticker') return serveFile(res, 'ticker.html');
      if (/^\/b\/[\w-]+$/.test(p)) return serveFile(res, 'board.html');
      if (p === '/training' || p === '/training/') return serveFile(res, 'board.html');
      if (p === '/static/js/scoring.js') return serveFile(res, 'scoring.js', __dirname);
      if (p === '/logo' || p === '/static/img/logo.png') return serveLogo(res);
      if (/^\/anleitung\/Anleitung-[\w-]+\.pdf$/.test(p)) return serveFile(res, p.slice(11), ANLEITUNG_DIR);
      // hochgeladene Sounds vor denen im Image
      if (p.startsWith('/static/sounds/') && SOUND_RE.test(p.slice(15)) && fs.existsSync(path.join(SOUND_DIR, p.slice(15)))) return serveFile(res, p.slice(15), SOUND_DIR);
      if (p.startsWith('/static/')) return serveFile(res, p.slice(8));
      if (p === '/favicon.ico') return serveFile(res, 'img/favicon.ico');
    }

    // Öffentliche API
    if (p === '/api/state' && req.method === 'GET') return ok(res, { rev, build: BUILD, ...L.publicView(st) });
    if (p === '/api/openapi.json' && req.method === 'GET') return ok(res, require('./openapi').spec(baseUrl(req), DEMO));
    if (p === '/api/docs' && req.method === 'GET') return serveFile(res, 'docs.html');
    if (p === '/api/events') {
      // no-transform: Proxys sollen nicht komprimieren/puffern; das 2-KB-Polster bringt puffernde Proxys zum Durchreichen
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`:${' '.repeat(2048)}\nretry: 3000\nevent: version\ndata: ${BUILD}\n\nevent: update\ndata: ${rev}\n\n`);
      clients.add(res);
      // Herzschlag als echtes Ereignis, damit die Seite merkt, dass die Verbindung lebt (Wachhund in common.js)
      const ping = setInterval(() => res.write(`event: ping\ndata: ${BUILD}\n\n`), 20000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    // eigene Sounds (<anlass>[-n].mp3), der Infoscreen wählt zufällig eine Variante
    // Fehler aus dem Browser (Board-Seite, Diagnose ältere Tablets) ins Log schreiben; gebremst, gekürzt
    if (p === '/api/clientlog' && req.method === 'POST') {
      const now = Date.now();
      clientLogs = clientLogs.filter((t) => now - t < 60e3);
      if (clientLogs.length < 30) {
        clientLogs.push(now);
        let b = {}; try { b = await readBody(req); } catch { /* egal */ }
        const txt = (v) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').slice(0, 600);
        console.warn(`Browser-Fehler von ${clientIp(req)} [${txt(b.page)}]: ${txt(b.msg)} | ${txt(b.ua)}`);
      }
      return ok(res, { ok: true });
    }
    // Infoscreens melden sich alle 10 s mit ihrem Ton-Zustand (für die Anzeige im Admin)
    if (p === '/api/screen' && req.method === 'POST') {
      const b = await readBody(req);
      const id = String(b.id || '').slice(0, 40);
      if (!id) return fail(res, 'id fehlt');
      if (b.gone) { if (screens.delete(id)) broadcast(); return ok(res, { ok: true }); }
      const ton = ['aus', 'klick', 'bereit'].includes(b.ton) ? b.ton : 'aus';
      const prev = screens.get(id);
      if (!prev && screens.size >= 50) return ok(res, { ok: true });
      screens.set(id, { ton, ip: clientIp(req), at: Date.now(), since: prev ? prev.since : Date.now() });
      if (!prev || prev.ton !== ton) broadcast();
      return ok(res, { ok: true });
    }
    if (p === '/api/sounds') return ok(res, { files: soundList().map((x) => x.file) });
    if (p === '/api/ticker.txt') return send(res, 200, L.tickerText(st), 'text/plain; charset=utf-8', { 'Access-Control-Allow-Origin': '*' });
    if (p === '/api/ticker.json') return send(res, 200, { text: L.tickerText(st), rev }, 'application/json; charset=utf-8', { 'Access-Control-Allow-Origin': '*' });

    // Board (Spieler am Board über QR-Code)
    let mm = p.match(/^\/api\/board\/([\w-]+)(\/result|\/live|\/dart|\/claim)?$/);
    if (mm) {
      const board = boardByToken(mm[1]);
      if (!board) return fail(res, 'Unbekannter Board-Code.', 404);
      const view = L.publicView(st);
      if (!mm[2] && req.method === 'GET') {
        const match = matchOnBoard(board, view);
        const next = view.group.filter((m) => m.status === 'pending').slice(0, 3).map((m) => ({ a: m.a, b: m.b }));
        const lk = lockCheck(board, url.searchParams.get('device'), clientIp(req));
        return ok(res, { board, name: st.settings.name, phase: st.phase, match, live: liveRaw(match), next, requireConfirm: st.settings.requireConfirm, rev, build: BUILD, lock: { mine: lk.ok, stale: !!lk.stale } });
      }
      // Gerät übernehmen (nur wenn das gekoppelte Gerät länger nicht aktiv war)
      if (mm[2] === '/claim' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.device) return fail(res, 'Gerätekennung fehlt.');
        const l = boardLocks.get(board);
        if (l && l.id !== b.device && Date.now() - l.at <= LOCK_STALE_MS) return send(res, 423, { ...lockedMsg, error: 'Das andere Gerät ist noch aktiv. Die Turnierleitung kann es im Admin freigeben.' });
        boardLocks.set(board, { id: b.device, at: Date.now(), ip: clientIp(req) });
        return ok(res, { ok: true });
      }
      // Eingaben nur vom gekoppelten Gerät
      if (req.method === 'POST' && mm[2] !== '/claim') {
        const peek = await readBody(req);
        req.body = peek;
        if (!lockCheck(board, peek.device, clientIp(req)).ok) return send(res, 423, lockedMsg);
      }
      // Laufende Aufnahme (noch nicht mit OK bestätigt): nur weiterreichen, nicht speichern
      if (mm[2] === '/dart' && req.method === 'POST') {
        const b = req.body;
        const m = matchOnBoard(board, view);
        if (!m || m.id !== b.matchId || !m.live || !m.live.starter || m.live.done) return ok(res, { ok: false });
        const n = st.live[m.id] ? st.live[m.id].visits.length : 0;
        if (Number(b.n) !== n) return ok(res, { ok: false, stale: true }); // Aufnahme ist inzwischen bestätigt
        const darts = Array.isArray(b.darts) ? b.darts.slice(0, 3).map((d) => (Array.isArray(d) ? [Number(d[0]), Number(d[1])] : null)) : [];
        if (!darts.every((d) => d && S.validDart(d))) return fail(res, 'Ungültiger Pfeil.');
        const who = m.live.toThrow;
        const ev = { board, matchId: m.id, n, who, name: (who === 'a' ? m.a : m.b).name, darts, at: Date.now() };
        const msg = `event: pfeil\ndata: ${JSON.stringify(ev)}\n\n`;
        for (const c of clients) c.write(msg);
        return ok(res, { ok: true });
      }
      if (mm[2] === '/live' && req.method === 'POST') {
        const b = req.body;
        const m = matchOnBoard(board, view);
        if (!m || m.id !== b.matchId) return send(res, 409, { error: 'Dieses Spiel läuft nicht (mehr) an diesem Board.', conflict: true });
        let out;
        try { out = L.liveOp(st, m.id, b); }
        catch (e) { if (e.conflict) return send(res, 409, { error: e.message, conflict: true }); throw e; }
        const seq = st.live[m.id] ? st.live[m.id].seq : null;
        // Einblendung sofort an alle (unabhängig vom gebündelten update-Event)
        if (b.op === 'visit') {
          const ev = L.visitEvent(st, m.id);
          if (ev) { const msg = `event: wurf\ndata: ${JSON.stringify(ev)}\n\n`; for (const c of clients) c.write(msg); }
        }
        let extra = {};
        if (out.result) extra = boardResult(m, board, out.result);
        changed();
        setImmediate(() => matrix.tick().catch(() => {}));
        return ok(res, { ok: true, seq, finished: !!out.result, ...extra });
      }
      if (mm[2] === '/result' && req.method === 'POST') {
        const b = req.body;
        const m = matchOnBoard(board, view);
        if (!m || m.id !== b.matchId) return fail(res, 'Dieses Spiel läuft nicht (mehr) an diesem Board. Seite neu laden.');
        if (m.reported) return fail(res, 'Für dieses Spiel liegt schon eine Meldung vor. Bitte bei der Turnierleitung melden.');
        const clean = L.validateResult(m.kind, m.target, b);
        const extra = boardResult(m, board, clean);
        changed();
        return ok(res, { ok: true, ...extra });
      }
    }

    // Admin
    if (p === '/api/login' && req.method === 'POST') {
      const b = await readBody(req);
      const role = roleForPassword(b.password || '');
      if (!role) { await new Promise((r) => setTimeout(r, 600)); return fail(res, 'Falsches Passwort.', 401); }
      const t = crypto.randomBytes(24).toString('base64url');
      sessions.set(t, { exp: Date.now() + 12 * 3600e3, role });
      // Hinter einem HTTPS-Proxy (Notlösung VPS) das Cookie nur per HTTPS senden
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { ok: true, role }, undefined, { 'Set-Cookie': `adm=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      sessions.delete(cookies(req).adm);
      return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': 'adm=; Path=/; Max-Age=0' });
    }
    if (p.startsWith('/api/admin')) {
      const role = roleOf(req);
      if (!role) {
        if (passwordFromHeader(req) != null) await new Promise((r) => setTimeout(r, 600)); // bremst Raten per API
        return fail(res, 'Bitte anmelden.', 401);
      }
      if (p === '/api/admin/state' && req.method === 'GET') {
        const locks = {}; boardLocks.forEach((l, k) => { locks[k] = { s: Math.round((Date.now() - l.at) / 1000), ip: l.ip || null }; });
        return ok(res, { rev, build: BUILD, version: VERSION, versionDate: VERSION_DATE, ...L.publicView(st, { admin: true }), role, boardLocks: locks, screens: [...screens.values()].map((x) => ({ ton: x.ton, ip: x.ip, s: Math.round((Date.now() - x.since) / 1000) })), sounds: soundList(), logo: logoInfo(), anleitungen: anleitungen(), settingsFull: st.settings, boardTokens: st.boardTokens, base: baseUrl(req), envPublicUrl: PUBLIC_URL, demo: DEMO, liveClients: clients.size, matrix: { lastError: matrix.lastError, lastOk: matrix.lastOk, lastSent: matrix.lastSent, paused: matrix.paused, finale: matrix.finaleActive } });
      }
      if (p === '/api/admin/export' && req.method === 'GET') {
        return send(res, 200, JSON.stringify(st, null, 1), 'application/json', { 'Content-Disposition': `attachment; filename="turnier-${new Date().toISOString().slice(0, 16).replace(':', '')}.json"` });
      }
      mm = p.match(/^\/api\/admin\/(\w+)$/);
      if (mm && req.method === 'POST' && actions[mm[1]]) {
        const b = await readBody(req);
        if (!allowed(role, mm[1], b)) return fail(res, 'Das darf nur der Admin.', 403);
        const out = (await actions[mm[1]](b)) || { ok: true };
        changed();
        return ok(res, out);
      }
    }
    fail(res, 'Nicht gefunden', 404);
  } catch (e) {
    fail(res, e.message || String(e));
  }
});

server.listen(PORT, () => console.log(`Turnierverwaltung läuft auf Port ${PORT} (Daten: ${DATA_DIR}, Version ${VERSION}${VERSION_DATE ? ' vom ' + VERSION_DATE : ''})`));
module.exports = server;
