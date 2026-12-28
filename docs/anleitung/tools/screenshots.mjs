// Screenshots für die Anleitungen (docs/anleitung/img/).
//
// Spielt auf einem FRISCHEN Testserver (DEMO=1, eigenes Datenverzeichnis!) einen Turniertag mit
// erfundenen Namen nach und fotografiert dabei Admin, Tablet, Zuschauerseite, Infoscreen und QR-Seite.
// Achtung: Das Skript löscht alle Turnierdaten auf dem Server – nie gegen den echten Server laufen lassen.
//
//   docker run -d --name steeldart-doku -p 8095:8080 -v "$PWD":/app:ro -w /app -v /tmp/doku-data:/data \
//     -e DATA_DIR=/data -e DEMO=1 -e ADMIN_PASSWORD=doku -e LEITUNG_PASSWORD=leitung \
//     -e PUBLIC_URL=http://192.168.178.50 node:22-alpine node src/server.js
//   chrome-headless-shell --remote-debugging-port=9333 --no-sandbox about:blank &
//   docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD":/repo -w /repo node:22-alpine \
//     node docs/anleitung/tools/screenshots.mjs http://127.0.0.1:8095 doku
import { connect } from './cdp.mjs';
import fs from 'fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8095';
const PW = process.argv[3] || 'doku';
const OUT = new URL('../img/', import.meta.url).pathname;
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null; // nur bestimmte Bilder (Fehlersuche)
fs.mkdirSync(OUT, { recursive: true });

// ---------- API ----------
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + PW };
async function api(path, body) {
  const r = await fetch(BASE + path, body === undefined ? { headers: H } : { method: 'POST', headers: H, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${j.error || r.status}`);
  return j;
}
const act = (a, b = {}) => api('/api/admin/' + a, b);
const adminState = () => api('/api/admin/state');
let TOK = {};
const board = (n) => api(`/api/board/${TOK[n]}`);
async function live(n, op) {
  const g = await board(n);
  return api(`/api/board/${TOK[n]}/live`, { matchId: g.match.id, seq: g.live.seq, ...op });
}
// Aufnahmen per API (ohne Gerätekennung – ist nicht gesperrt)
async function visits(n, list) { for (const darts of list) await live(n, { op: 'visit', darts }); }
async function startMatch(n, starter = 'a') {
  await live(n, { op: 'ok', who: 'a' }); await live(n, { op: 'ok', who: 'b' });
  await live(n, { op: 'starter', who: starter });
}
const T20 = [20, 3], T19 = [19, 3], S20 = [20, 1], S5 = [5, 1], S1 = [1, 1], MISS = [0, 0];

// ---------- Browser ----------
const CDP_PORT = Number(process.env.CDP_PORT || 9333);
// Reste früherer Läufe schließen (offene Board-Seiten würden die Tablets sonst weiter koppeln)
for (const t of await (await fetch(`http://${process.env.CDP_HOST || '127.0.0.1'}:${CDP_PORT}/json`)).json())
  if (t.type === 'page' && t.url.startsWith(BASE)) await fetch(`http://${process.env.CDP_HOST || '127.0.0.1'}:${CDP_PORT}/json/close/${t.id}`);
const c = await connect(CDP_PORT);
const { ev, sleep } = c;
let shots = 0;
async function shot(name, opts = {}) {
  if (ONLY && !ONLY.has(name)) return;
  await sleep(opts.wait ?? 500);
  let clip;
  if (opts.sel) {
    clip = await ev(`(() => { const e = document.querySelector(${JSON.stringify(opts.sel)}); if (!e) return null; const r = e.getBoundingClientRect(); const p = ${opts.pad ?? 8};
      return { x: Math.max(0, r.left - p), y: Math.max(0, r.top + scrollY - p), width: r.width + 2 * p, height: r.height + 2 * p }; })()`);
    if (!clip) throw new Error('Element fehlt: ' + opts.sel);
    if (opts.maxH) clip.height = Math.min(clip.height, opts.maxH);
  } else if (opts.full) {
    const h = await ev('Math.ceil(document.documentElement.scrollHeight)');
    clip = { x: 0, y: 0, width: await ev('innerWidth'), height: Math.min(h, opts.maxH || 4000) };
  }
  const s = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!clip, ...(clip ? { clip: { scale: 1, ...clip } } : {}) });
  fs.writeFileSync(OUT + name + '.png', Buffer.from(s.data, 'base64'));
  shots++; console.log('  ✓', name);
}
const click = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('fehlt: ' + ${JSON.stringify(sel)}); e.click(); return true; })()`);
const tab = async (v) => { await click(`#tabs button[data-v=${v}]`); await sleep(600); };
const DESK = async () => c.size(1100, 900, false, 1.5);
const TABLET = async () => c.size(800, 1220, true, 1);
const PHONE = async () => c.size(390, 844, true, 2);
const BEAMER = async () => c.size(1920, 1080, false, 1);
const loginBrowser = async () => {
  await c.go(BASE + '/admin', 800);
  await ev(`fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:${JSON.stringify(PW)}})}).then(r=>r.ok)`);
};
// Testmodus nur kurz zum Simulieren einschalten (sonst steht der gelbe Balken in den Bildern)
const demo = async (mode, count) => { await act('settings', { testMode: true }); try { await act('demoPlay', { mode, count }); } finally { await act('settings', { testMode: false }); } };
// Infoscreen ohne die Auslosungs-Animation (läuft nach dem Auslosen einige Minuten)
const noDraw = () => ev(`document.head.insertAdjacentHTML('beforeend', '<style>#draw{display:none!important}</style>')`);
const phoneTop = () => ev(`window.scrollTo(0, document.getElementById('tabs').getBoundingClientRect().top + scrollY - 10)`);
const admin = async (v, wait = 1500) => { await DESK(); await c.go(BASE + '/admin', wait); if (v) await tab(v); };

// Erfundene Namen (keine echten Personen)
const NAMES = `Andreas Haug|Bettina Kohler|Christian Lehmann|Daniela Ruoff|Elias Bühler|Franziska Schäfer|Georg Maier|Hannah Weiß
Ingo Beck|Jana Seitz|Kevin Hahn|Laura Vogt|Markus Roth|Nadine Frank|Oliver Graf|Patrick Keller|Ramona Wolf|Sebastian Kuhn
Tobias Berger|Ulrike Lang|Valentin Huber|Werner Dreher|Yvonne Esslinger|Zoran Petrović|Alexander Wenzler|Benedikt Stehle
Carina Bitzer|Dominik Haller|Erik Sauter|Florian Kiefer|Gabriel Eppler|Heike Raible|Jonas Zimmermann|Katrin Speidel
Lukas Wössner|Marco Fauser|Nico Gommel|Philipp Schuler|Raphael Kaupp|Simon Rebstock|Timo Hermle|Uwe Strobel
Vanessa Hezel|Waldemar Kohl`.split(/[|\n]/).map((s) => s.trim());

console.log('Vorbereitung …');
await act('resetAll');
await act('settings', { name: '5. Open-Steeldart-Turnier 2026', boards: 6, groupRounds: 3, championsSize: 0, autoCall: true, requireConfirm: false, testMode: false, beamerMode: 'boards', beamerBoards: [], tickerMessage: '', publicUrl: 'http://192.168.178.50' });
for (let b = 1; b <= 6; b++) await act('releaseBoard', { board: b });
TOK = (await adminState()).boardTokens; // Freigeben gibt neue Board-Codes

// ---------- 1. Anmeldung ----------
await DESK();
await c.go(BASE + '/admin', 500);
await ev(`fetch('/api/logout',{method:'POST'}).catch(()=>{})`);
await c.go(BASE + '/admin', 1200);
await shot('admin-login', { sel: '#login', pad: 30 });
await loginBrowser();

// ---------- 2. Spieler ----------
await admin('pl');
await ev(`document.getElementById('names').value = ${JSON.stringify(NAMES.slice(0, 4).join('\n'))}`);
await shot('admin-spieler-hinzufuegen', { sel: '#v-pl section.card' });
await act('addPlayers', { names: NAMES.join('\n') });
let st = await adminState();
// 41 erscheinen, 3 nicht; ein Ersatzspieler aus dem Orga-Team macht die Zahl gerade
const absent = new Set(['Laura Vogt', 'Uwe Strobel', 'Heike Raible']);
for (const p of st.players) if (!absent.has(p.name)) await act('updatePlayer', { id: p.id, checkedIn: true });
await act('addPlayers', { names: 'Didi (Orga)', checkedIn: true });
st = await adminState();
await act('updatePlayer', { id: st.players.find((p) => p.name === 'Didi (Orga)').id, sub: true });
await admin('pl');
await shot('admin-spieler-liste', { sel: '#v-pl > section:nth-of-type(2)', maxH: 620 });

// ---------- 3. Vor der Auslosung ----------
await admin('ov');
await shot('admin-vor-auslosung', { sel: '#statusCard' });
// Tablet vor dem Start
await TABLET(); await c.go(`${BASE}/ticker`, 800);
await ev(`localStorage.setItem('steeldart-geraet', 'doku-tablet')`); await c.go(`${BASE}/b/${TOK[1]}`, 1800);
await shot('tablet-warten');

// ---------- 4. Auslosung ----------
await act('draw');
await BEAMER(); await c.go(BASE + '/infoscreen', 9000);
await shot('infoscreen-auslosung');
await admin('ov', 2000);
await shot('admin-nach-auslosung', { full: true, maxH: 1300 });
st = await adminState();
const pid = (name) => st.players.find((p) => p.name === name).id;
const busy = new Set();
const onBoard = {};
for (let b = 1; b <= 6; b++) { const g = await board(b); onBoard[b] = g.match; busy.add(g.match.a.id); busy.add(g.match.b.id); }
const free = st.players.filter((p) => !busy.has(p.id) && !p.sub).map((p) => p.id);
// Schiris: Board 1–4 Spieler, Board 5 ein Helfer, Board 6 fehlt noch (gelb)
for (let b = 1; b <= 4; b++) await act('setSchiri', { matchId: onBoard[b].id, playerId: free[b] });
await act('setSchiri', { matchId: onBoard[5].id, name: 'Moni (Theke)' });
await admin('ov', 1500);
await shot('admin-board-schiri-fehlt', { sel: '#boards > :nth-child(6)' });
await shot('admin-board-kachel', { sel: '#boards > :nth-child(1)' });
await click('#boards > :nth-child(2) .qrz'); await sleep(400);
{ const r = await ev(`(() => { const t = document.querySelector('#boards > :nth-child(2)').getBoundingClientRect(), p = document.querySelector('#boards > :nth-child(2) .qrpop').getBoundingClientRect();
    return { x: t.left - 8, y: t.top + scrollY - 8, width: Math.max(t.right, p.right) - t.left + 16, height: Math.max(t.bottom, p.bottom) - t.top + 16 }; })()`);
  if (!ONLY || ONLY.has('admin-board-qr')) { const s = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { scale: 1, ...r } }); fs.writeFileSync(OUT + 'admin-board-qr.png', Buffer.from(s.data, 'base64')); shots++; console.log('  ✓ admin-board-qr'); } }
await click('#boards > :nth-child(2) .qrz'); await sleep(300);

// ---------- 5. Tablet: Begrüßung, Los, Scoring ----------
await TABLET(); await c.go(`${BASE}/b/${TOK[1]}`, 1800);
await shot('tablet-begruessung');
await click('[data-k=ok][data-who=a]'); await sleep(700);
await shot('tablet-begruessung-ok');
await click('[data-k=ok][data-who=b]'); await sleep(700);
await click('[data-k=draw]'); await sleep(3500);
await shot('tablet-los');
{ const g = await board(1); const other = g.live.starter === 'a' ? 'b' : 'a';
  await click(`[data-k=setstarter][data-who=${other}]`); await sleep(800);
  await shot('tablet-los-ueberstimmt');
  if (other !== 'a') { await click('[data-k=setstarter][data-who=a]'); await sleep(600); } }
await click('[data-k=start]'); await sleep(1000);
await shot('tablet-scoring-start');
// Ein paar Aufnahmen per Tablet-Tasten: T20 T20 S20 → 140
const tapN = async (n, m) => { if (m) await click(`[data-k=mode][data-m="${m}"]`); await click(`[data-k=n][data-n="${n}"]`); await sleep(150); };
await click('[data-k=mode][data-m="3"]'); await sleep(200);
await shot('tablet-triple-gewaehlt', { sel: '.score', pad: 0 });
await tapN(20); await tapN(20, 3); await sleep(300);
await shot('tablet-zwei-pfeile');
await tapN(20); await sleep(300);
await shot('tablet-aufnahme-140');
await click('[data-k=okv]'); await sleep(1200);
// weiter per API bis zu einer Finish-Situation: A hat 361, B wirft
await visits(1, [[S20, S5, S1], [T20, T19, S20], [T19, S5, S20], [T20, T19, [3, 2]], [S5, S1, S20]]);
await sleep(1500);
// A steht jetzt auf 101 → Finish-Vorschlag sichtbar
await shot('tablet-finish-vorschlag');
await tapN(19, 3); await sleep(300);
await shot('tablet-finish-nach-t19');
await click('[data-k=clr]'); await sleep(300);
// Überworfen: T20 T20 bei Rest 101
await tapN(20, 3); await tapN(20, 3); await sleep(300);
await shot('tablet-ueberworfen');
await click('[data-k=clr]'); await sleep(300);
await click('[data-k=help]'); await sleep(600);
await shot('tablet-hilfe');
await click('[data-k=close]'); await sleep(300);

// Admin sieht den Live-Stand
await admin('ov', 1500);
await shot('admin-board-live', { sel: '#boards > :nth-child(1)' });

// Leg 1 beenden: A checkt 101 (T19 S12 D16 → 57+12+32)
await TABLET(); await c.go(`${BASE}/b/${TOK[1]}`, 1800);
await tapN(19, 3); await tapN(12); await tapN(16, 2); await sleep(400);
await shot('tablet-finish');
await click('[data-k=okv]'); await sleep(2500);
await shot('tablet-leg-gewonnen');
// Leg 2: B beginnt und gewinnt; Leg 3: A gewinnt
await visits(1, [[T20, T20, T20], [S20, S20, S5], [T20, T20, T20], [S20, S5, S1], [T20, T19, [12, 2]]]); // B 501-180-180-141=0
await visits(1, [[T20, T20, S20], [S20, S20, S20], [T20, T20, S20], [S5, S5, S5], [T20, T20, S20], [S20, S20, S20], [T20, S1, [10, 2]]]);
await sleep(2500);
await shot('tablet-ergebnis-bestaetigen');
await click('[data-k=endok][data-who=a]'); await sleep(1000);
await shot('tablet-ergebnis-einer-bestaetigt');
await click('[data-k=endok][data-who=b]'); await sleep(1500);
await shot('tablet-danke');
await sleep(4000);

// Notfall-Eingabe an Board 2
await startMatch(2);
await c.go(`${BASE}/b/${TOK[2]}`, 1800);
// Board 2 ist mit einem anderen Gerät noch nicht gekoppelt – derselbe Browser darf
await click('[data-k=manual]'); await sleep(600);
await ev(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
  set('mr0a', '0'); set('mr0b', '64'); set('mr1a', '32'); set('mr1b', '0'); set('mr2a', '0'); set('mr2b', '121'); })()`);
await sleep(400);
await shot('tablet-notfall');
await click('[data-k=close]'); await sleep(300);

// Gesperrt: zweites Gerät öffnet Board 1
await ev(`localStorage.setItem('steeldart-geraet', 'zweitgeraet-doku')`);
await c.go(`${BASE}/b/${TOK[1]}`, 1800);
await shot('tablet-gesperrt');
await ev(`localStorage.setItem('steeldart-geraet', 'doku-tablet')`);
for (let b = 1; b <= 6; b++) await act('releaseBoard', { board: b });
TOK = (await adminState()).boardTokens;

// Unbekannter Board-Code (z. B. alter QR-Code nach „Gerät freigeben“)
await c.go(`${BASE}/b/alterCode`, 1800);
await shot('tablet-unbekannt');

// Fehleranzeige (ältere Tablets): common.js blockieren = Seite startet nicht
await c.send('Network.enable'); await c.send('Network.setBlockedURLs', { urls: ['*/static/js/common.js*'] });
await c.go(`${BASE}/b/${TOK[1]}`, 2000);
await shot('tablet-fehler');
await c.send('Network.setBlockedURLs', { urls: [] });

// ---------- 6. Mitten in der Vorrunde ----------
console.log('Vorrunde spielen …');
await demo('count', 34);
// laufende Spiele an Board 1–4 mit Live-Ständen, Board 5 begrüßt, Board 6 wartet
for (const [b, list] of [[1, [[T20, S20, S5], [S20, S1, S5], [T20, T20, S20], [T19, S5, S1]]], [2, [[S20, S20, S20], [T20, S20, S20], [S5, S1, S20]]],
  [3, [[T20, T20, T20], [S20, S5, S1], [T20, S20, S20], [S20, S20, S5], [T19, T19, S20], [S1, S5, S20]]], [4, [[T19, S20, S1], [S20, S20, S20]]]]) {
  await startMatch(b, b % 2 ? 'a' : 'b'); await visits(b, list);
}
await live(5, { op: 'ok', who: 'a' });
// Pfeil live an Board 3 (laufende Aufnahme)
{ const g = await board(3); await api(`/api/board/${TOK[3]}/dart`, { matchId: g.match.id, n: g.live.visits.length, darts: [T20, T20] }); }
await admin('ov', 2000);
await shot('admin-spielbetrieb', { full: true, maxH: 1500 });
await shot('admin-als-naechstes', { sel: '#queue', maxH: 400 });

await PHONE(); await c.go(BASE + '/', 2500); await phoneTop();
await shot('zuschauer-live');
await click('#tabs button[data-v=plan]'); await sleep(500);
await ev(`(() => { const q = document.getElementById('q'); q.value = 'Bettina'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
await sleep(600); await ev('document.activeElement.blur()'); await sleep(300); await phoneTop(); await sleep(300); await phoneTop();
await shot('zuschauer-spielplan');
await click('#tabs button[data-v=table]'); await sleep(600); await phoneTop();
await shot('zuschauer-tabelle');

await BEAMER(); await c.go(BASE + '/infoscreen', 3000); await noDraw();
await shot('infoscreen-boards');
await act('settings', { beamerBoards: [3] }); await sleep(1500);
await shot('infoscreen-ein-board');
await act('settings', { beamerBoards: [], beamerMode: 'qr' }); await sleep(1500);
await shot('infoscreen-qr');
await act('settings', { beamerMode: 'boards' });

await admin('gp', 1500);
await shot('admin-vorrunde', { full: true, maxH: 900 });
await click('#gpTable [data-act=res]'); await sleep(600);
await shot('admin-ergebnis-aendern', { sel: '#dlg', pad: 0 });

await admin('in');
await shot('admin-infoscreen', { sel: '#v-in > section:first-child' });
await admin('led');
await shot('admin-led', { full: true, maxH: 1400 });
await admin('se');
await shot('admin-einstellungen', { full: true, maxH: 2200 });
await shot('admin-anleitungen', { sel: '#docsCard' });

// QR-Seite
await DESK(); await c.go(BASE + '/qr#b1', 2000);
await shot('qr-seite', { full: true, maxH: 1500 });

// ---------- 7. Vorrunde fertig, Tabelle ----------
console.log('Vorrunde fertig spielen …');
for (let b = 1; b <= 6; b++) await act('resetLive', { matchId: (await board(b)).match?.id }).catch(() => {});
await demo('group');
await admin('tb', 1500);
await shot('admin-tabelle', { full: true, maxH: 1400 });
await admin('ov', 1500);
await shot('admin-finalrunden-erzeugen', { sel: '#statusCard' });

// ---------- 8. Finalrunden ----------
await act('finals');
await demo('count', 22);
await admin('fi', 1500);
await shot('admin-finalrunden', { full: true, maxH: 1600 });
await PHONE(); await c.go(BASE + '/', 2000);
await click('#tabs button[data-v=cf]'); await sleep(800); await phoneTop();
await shot('zuschauer-champions');
// Shootout am Tablet (Rising Stars)
st = await adminState();
for (let b = 1; b <= 6; b++) {
  const g = await board(b);
  if (g.match && g.match.kind === 'shootout') {
    await startMatch(b);
    await visits(b, [[[20, 1], [19, 3], [5, 1]], [[18, 1], [20, 3], [0, 0]], [[1, 1], [20, 1], [20, 1]]]);
    await TABLET(); await c.go(`${BASE}/b/${TOK[b]}`, 1800);
    await tapN(20, 3); await tapN(7);
    await shot('tablet-shootout');
    break;
  }
}
await BEAMER(); await act('settings', { beamerMode: 'cf' }); await c.go(BASE + '/infoscreen', 3000); await noDraw();
await shot('infoscreen-baum');

// ---------- 9. Turnierende ----------
console.log('Turnier zu Ende spielen …');
for (let b = 1; b <= 6; b++) await act('resetLive', { matchId: (await board(b)).match?.id }).catch(() => {});
await act('settings', { beamerMode: 'boards' });
await demo('all');
await c.go(BASE + '/infoscreen', 4000); await noDraw();
await shot('infoscreen-ende', { wait: 1500 });

await c.close();
console.log(`${shots} Screenshots in ${OUT}`);
process.exit(0);
