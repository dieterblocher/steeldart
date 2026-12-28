'use strict';
// Turnierlogik: Vorrunde (Partial Round Robin), Tabelle, K.-o.-Bäume, Board-Zuteilung.
// Alles ist aus dem gespeicherten Zustand ableitbar; gespeichert werden nur Eingaben.

const Scoring = require('./scoring');
const BYE = 'BYE';

function defaultState() {
  return {
    version: 1,
    settings: {
      name: '5. Open-Steeldart-Turnier 2026',
      boards: 6,
      groupRounds: 3,
      championsSize: 0, // 0 = automatisch (32 ab 40 Spielern, sonst 16)
      risingSize: 16,
      requireConfirm: false,
      autoCall: true,
      tickerMessage: '',
      tickerParts: { nachricht: true, aufrufe: true, ergebnisse: true }, // was im Lauftext steht (LED, /ticker)
      beamerSeconds: 15,
      testMode: false,      // Testmodus: Spiele simulieren (nur wenn der Container mit DEMO=1 läuft)
      beamerMode: 'boards', // Beamer-Ansicht: 'boards' (Standard) | 'cf'/'rs' Turnierbaum | 'qr' QR-Code zur Zuschauerseite
      beamerBoards: [],     // welche Boards der Beamer zeigt; leer = alle
      // Ton am Beamer (spielt nur, wo am Gerät der Lautsprecher eingeschaltet ist): an = Hauptschalter, dann je Anlass:
      // s180, bull (Finish auf Bull), highfinish (ab 100), matchdart, bust (ab Rest 60), sieg (Spielende + Siegername),
      // sieger (Turniersieg), aufrufe (Board-Aufrufe), erinnerung (nach 3/6 min ohne Start), auslosung (Namen ansagen), durchsage
      ton: { an: true, s180: true, bull: true, highfinish: true, matchdart: true, bust: true, sieg: true, sieger: true, aufrufe: true, erinnerung: true, auslosung: true, durchsage: true },
      publicUrl: '',        // öffentliche Adresse (QR-Codes); leer = PUBLIC_URL bzw. Proxy-Header
      matrixEnabled: false,
      matrixUrl: '',
      matrixColor: 'auto',
      matrixBg: 'none',
      matrixFinale: true, // Champions-Finale live auf der LED-Laufschrift (Legs, Restpunkte, 180)
    },
    phase: 'setup', // setup | group | finals | done
    players: [],    // {id, name, checkedIn, startNr, sub}
    group: [],      // {id, round, num, a, b, result, status, board, calledAt, reported}
    finals: null,   // {champ:{size, seeds}, rs:{size, seeds, playIn}, results:{}, calls:{}}
    log: [],        // {t, text}
    live: {},       // matchId -> {board, a, b, schiri, ok:{a,b}, starter, visits, seq} (Board-Tablet)
    lastLoser: {},  // board -> Spieler-ID des letzten Verlierers (wird Schiri des nächsten Spiels)
    seq: 1,
  };
}

const uid = (st, p) => `${p}${st.seq++}`;

// ---------- Vorrunde ----------

// Circle-Methode: Runde 1 = 1–N, 2–(N−1) … wie 2025; keine Doppelbegegnung über alle Runden.
function circlePairings(ids, rounds) {
  const arr = ids.slice();
  if (arr.length % 2) arr.push(BYE);
  const n = arr.length;
  const fixed = arr[n - 1];
  const rot = arr.slice(0, n - 1);
  const m = n - 1;
  const out = [];
  for (let r = 0; r < Math.min(rounds, m); r++) {
    const pairs = [[rot[r % m], fixed]];
    for (let i = 1; i < n / 2; i++) pairs.push([rot[(r + i) % m], rot[(r - i + m) % m]]);
    out.push(pairs);
  }
  return out;
}

function drawAndCreateGroup(st, rng = Math.random) {
  const active = st.players.filter((p) => p.checkedIn);
  if (active.length < 4) throw new Error('Mindestens 4 eingecheckte Spieler nötig.');
  const shuffled = active.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  st.players.forEach((p) => { p.startNr = null; });
  shuffled.forEach((p, i) => { p.startNr = i + 1; });
  const ids = shuffled.map((p) => p.id);
  const rounds = circlePairings(ids, st.settings.groupRounds);
  st.group = [];
  let num = 1;
  rounds.forEach((pairs, r) => {
    pairs.forEach(([a, b]) => {
      // kleinere Startnummer zuerst (wirft beim Ausbullen zuerst)
      const pa = a === BYE ? Infinity : startNr(st, a);
      const pb = b === BYE ? Infinity : startNr(st, b);
      const [x, y] = pa <= pb ? [a, b] : [b, a];
      const m = { id: uid(st, 'g'), round: r + 1, num: num++, a: x, b: y, result: null, status: 'pending', board: null };
      if (y === BYE) { m.result = { legsA: 2, legsB: 0, restA: 0, restB: 0, bye: true }; m.status = 'done'; }
      st.group.push(m);
    });
  });
  st.phase = 'group';
  st.drawAt = Date.now(); // Beamer zeigt die Auslosung als Animation
  st.finals = null;
}

const startNr = (st, id) => (st.players.find((p) => p.id === id) || {}).startNr || 0;
const pname = (st, id) => (id === BYE ? 'Freilos' : (st.players.find((p) => p.id === id) || {}).name || '?');

function standings(st, opts = {}) {
  const rows = new Map();
  st.players.filter((p) => p.startNr).forEach((p) => rows.set(p.id, {
    id: p.id, name: p.name, startNr: p.startNr, sub: !!p.sub,
    played: 0, wins: 0, losses: 0, legsFor: 0, legsAgainst: 0, scoreDiff: 0,
  }));
  for (const m of st.group) {
    if (m.status !== 'done' || !m.result) continue;
    const r = m.result;
    const A = rows.get(m.a), B = rows.get(m.b);
    if (A) {
      A.played++; A.legsFor += r.legsA; A.legsAgainst += r.legsB; A.scoreDiff += (r.restB || 0) - (r.restA || 0);
      if (r.legsA > r.legsB) A.wins++; else A.losses++;
    }
    if (B) {
      B.played++; B.legsFor += r.legsB; B.legsAgainst += r.legsA; B.scoreDiff += (r.restA || 0) - (r.restB || 0);
      if (r.legsB > r.legsA) B.wins++; else B.losses++;
    }
  }
  const list = [...rows.values()].map((r) => ({ ...r, legDiff: r.legsFor - r.legsAgainst }));
  // Ersatzspieler laufen außer Wertung ans Tabellenende
  list.sort((x, y) => (x.sub - y.sub) || (y.wins - x.wins) || (y.legDiff - x.legDiff) || (y.scoreDiff - x.scoreDiff) || (x.startNr - y.startNr));
  // Stechen an der Grenze Champions / Rising Stars ersetzt dort die Startnummer
  if (!opts.raw) {
    const t = cutTie(st);
    if (t) {
      const start = t.from - 1;
      const byId = new Map(list.slice(start, start + t.ids.length).map((r) => [r.id, r]));
      t.order.forEach((id, i) => { list[start + i] = byId.get(id); byId.get(id).tie = true; });
    }
  }
  let rank = 0;
  list.forEach((r) => { r.rank = r.sub ? null : ++rank; });
  return list;
}

// ---------- Stechen an der Grenze (Platz 32/33 bzw. 16/17) ----------
// Sind Spieler an der Grenze in Siegen, Leg- und Scoredifferenz gleich, entscheidet ein Stechen:
// alle Gleichen werfen 3 Pfeile, die höheren Summen füllen die freien Plätze. Bleibt es an der
// Grenze gleich, werfen nur die Betroffenen noch einmal.
const sameRecord = (x, y) => x.wins === y.wins && x.legDiff === y.legDiff && x.scoreDiff === y.scoreDiff;

function cutTie(st) {
  if (st.phase === 'setup') return null;
  // Erst wenn die Vorrunde fertig ist – vorher kann sich der Gleichstand noch auflösen
  if (st.group.some((m) => m.status !== 'done')) return null;
  const table = standings(st, { raw: true }).filter((r) => !r.sub);
  const cut = st.finals ? st.finals.champ.size : champSizeFor(st, table.length);
  if (table.length <= cut || !sameRecord(table[cut - 1], table[cut])) return null;
  const group = table.filter((r) => sameRecord(r, table[cut - 1]));
  const from = table.indexOf(group[0]) + 1;
  const ids = group.map((r) => r.id);
  const key = ids.slice().sort().join(',') + '@' + cut;
  const rounds = st.tiebreak && st.tiebreak.key === key ? st.tiebreak.rounds : [];
  const vec = (id) => rounds.map((r) => (id in r.scores ? r.scores[id] : -1));
  const cmp = (x, y) => { const a = vec(x), b = vec(y); for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i]; return 0; };
  const order = ids.slice().sort(cmp); // stabil: bei Gleichheit Startnummer
  const free = cut - from + 1;
  const resolved = cmp(order[free - 1], order[free]) !== 0;
  const next = resolved ? [] : order.filter((id) => cmp(id, order[free - 1]) === 0);
  return { key, cut, from, to: from + ids.length - 1, free, ids, order, rounds, resolved, next };
}

function addTiebreakRound(st, scores) {
  const t = cutTie(st);
  if (!t || t.resolved) throw new Error('Es ist kein Stechen nötig.');
  const clean = {};
  for (const id of t.next) {
    const v = Number((scores || {})[id]);
    if (!Number.isInteger(v) || v < 0 || v > 180) throw new Error(`Punkte für ${pname(st, id)} fehlen (0–180).`);
    clean[id] = v;
  }
  st.tiebreak = { key: t.key, rounds: [...t.rounds, { scores: clean, at: Date.now() }] };
  const after = cutTie(st);
  logResult(st, `Stechen um Platz ${t.cut}: ${t.next.map((id) => `${pname(st, id)} ${clean[id]}`).join(', ')}${after && after.resolved ? '' : ' – es wird weiter gestochen'}`);
}

// ---------- K.-o.-Bäume ----------

function seedOrder(size) {
  let order = [1, 2];
  while (order.length < size) {
    const n = order.length * 2 + 1;
    order = order.flatMap((s) => [s, n - s]);
  }
  return order;
}

const ROUND_NAMES = { 32: 'Sechzehntelfinale', 16: 'Achtelfinale', 8: 'Viertelfinale', 4: 'Halbfinale', 2: 'Finale' };
const ROUND_SHORT = { 32: 'SF', 16: 'AF', 8: 'VF', 4: 'HF', 2: 'F' };

function nextPow2(n) { let p = 1; while (p < n) p *= 2; return p; }

// Größe des Champions Finale: 32 ab 40 Spielern (ohne Ersatz), sonst 16; bei wenigen Spielern kleiner
function champSizeFor(st, N) {
  let cs = st.settings.championsSize || (N >= 40 ? 32 : 16);
  if (N < cs) cs = nextPow2(Math.max(2, N));
  return cs;
}

function createFinals(st) {
  if (st.group.some((m) => m.status !== 'done')) throw new Error('Es sind noch Vorrundenspiele offen.');
  const tie = cutTie(st);
  if (tie && !tie.resolved) throw new Error(`Erst das Stechen um Platz ${tie.cut} entscheiden (Reiter Tabelle): ${tie.next.map((id) => pname(st, id)).join(', ')}.`);
  const table = standings(st).filter((r) => !r.sub);
  const N = table.length;
  const cs = champSizeFor(st, N);
  const champSeeds = table.slice(0, cs).map((r) => r.id);
  const rest = table.slice(cs).map((r) => r.id);
  const rsSize = st.settings.risingSize || 16;
  let rs = null;
  if (rest.length >= 2) {
    const R = rest.length;
    if (R <= rsSize) {
      rs = { size: nextPow2(R), seeds: rest, playIn: [] };
    } else {
      // Vorqualifikation: die Besten direkt, die unteren 2·(R−size) spielen um die letzten Plätze.
      // Mehr als 2·size übrig (nur mit kleinem Champions Finale von Hand): die Letzten bekommen keinen Platz.
      const U = Math.min(R, 2 * rsSize);
      const k = U - rsSize;
      const D = rsSize - k;
      const seeds = rest.slice(0, D);
      const playIn = [];
      for (let i = 1; i <= k; i++) playIn.push({ id: `rsq${i}`, seed: D + i, a: rest[D + i - 1], b: rest[U - i] });
      rs = { size: rsSize, seeds, playIn, extra: rest.slice(U) };
    }
  }
  st.finals = { champ: { size: cs, seeds: champSeeds }, rs, results: {}, calls: {} };
  st.phase = 'finals';
}

// Baut die Spielstruktur eines Baums (ohne Spieler) – deterministisch aus der Größe.
function bracketSkeleton(prefix, size) {
  const rounds = [];
  const order = seedOrder(size);
  const r0 = [];
  for (let i = 0; i < size / 2; i++) r0.push({ id: `${prefix}0-${i}`, seeds: [order[2 * i], order[2 * i + 1]] });
  rounds.push(r0);
  let cur = r0, rIdx = 1;
  while (cur.length > 1) {
    const nxt = [];
    for (let i = 0; i < cur.length / 2; i++) nxt.push({ id: `${prefix}${rIdx}-${i}`, from: [cur[2 * i].id, cur[2 * i + 1].id] });
    rounds.push(nxt); cur = nxt; rIdx++;
  }
  return rounds;
}

// Löst alle Finalspiele auf: Spieler, Sieger, Freilose. Gibt eine flache Liste zurück.
function resolveFinals(st) {
  const F = st.finals;
  if (!F) return [];
  const out = [];
  const byId = {};
  const add = (m) => { out.push(m); byId[m.id] = m; return m; };

  const decide = (m) => {
    const [a, b] = [m.a, m.b];
    m.winner = null; m.loser = null; m.walkover = false;
    if (m.waiting) return;
    if (a == null && b == null) { m.walkover = true; return; }
    if (a == null || b == null) { m.walkover = true; m.winner = a ?? b; return; }
    const r = F.results[m.id];
    if (r && r.a === a && r.b === b) {
      m.result = r;
      const aw = m.kind === 'shootout' ? r.scoreA > r.scoreB : r.legsA > r.legsB;
      m.winner = aw ? a : b; m.loser = aw ? b : a;
    }
  };

  const tree = (key, label, def, seedsFn) => {
    if (!def) return;
    const sk = bracketSkeleton(key, def.size);
    const nRounds = sk.length;
    sk.forEach((round, ri) => {
      const remaining = def.size / Math.pow(2, ri);
      round.forEach((s, i) => {
        const m = {
          id: s.id, tree: key, treeLabel: label, roundIdx: ri, idx: i,
          roundName: ROUND_NAMES[remaining] || `Runde ${ri + 1}`,
          short: `${ROUND_SHORT[remaining] || 'R' + (ri + 1)}${round.length > 1 ? i + 1 : ''}`,
          kind: key === 'rs' ? 'shootout' : 'legs',
          target: key === 'rs' ? null : (ri === nRounds - 1 ? 3 : 2),
          from: s.from || null,
        };
        if (s.seeds) {
          const sl = s.seeds.map(seedsFn);
          m.a = sl[0].id; m.b = sl[1].id; m.waiting = sl[0].waiting || sl[1].waiting;
          m.seedA = s.seeds[0]; m.seedB = s.seeds[1];
          // SF-Nummer wie 2025: Spiel n = Platz n gegen size+1−n
          if (ri === 0) m.short = `${ROUND_SHORT[remaining] || 'R1-'}${Math.min(...s.seeds)}`;
        } else {
          const fa = byId[s.from[0]], fb = byId[s.from[1]];
          m.waiting = (fa.winner == null && !fa.walkover) || (fb.winner == null && !fb.walkover);
          m.a = fa.winner ?? null; m.b = fb.winner ?? null;
          if (m.waiting) { m.aKnown = fa.winner; m.bKnown = fb.winner; }
        }
        decide(m);
        add(m);
      });
    });
    // Spiel um Platz 3
    const semis = sk[nRounds - 2];
    if (semis && semis.length === 2) {
      const s1 = byId[semis[0].id], s2 = byId[semis[1].id];
      const m = {
        id: `${key}-p3`, tree: key, treeLabel: label, roundIdx: nRounds - 1, idx: 1,
        roundName: 'Spiel um Platz 3', short: 'P3', kind: key === 'rs' ? 'shootout' : 'legs', target: key === 'rs' ? null : 2,
        third: true,
      };
      m.waiting = s1.loser == null || s2.loser == null;
      m.a = s1.loser ?? null; m.b = s2.loser ?? null;
      if (!s1.walkover && !s2.walkover) decide(m); else { m.waiting = false; decide(m); }
      add(m);
    }
  };

  // Champions
  tree('cf', 'Champions Finale', F.champ, (seed) => ({ id: F.champ.seeds[seed - 1] ?? null }));

  // Rising Stars: Vorqualifikation zuerst
  if (F.rs) {
    const pq = {};
    for (const q of F.rs.playIn) {
      const m = { id: q.id, tree: 'rs', treeLabel: 'Rising Stars Finale', roundIdx: -1, idx: q.seed, roundName: 'Vorqualifikation', short: `VQ${q.seed}`, kind: 'shootout', a: q.a, b: q.b };
      decide(m); add(m); pq[q.seed] = m;
    }
    tree('rs', 'Rising Stars Finale', F.rs, (seed) => {
      if (pq[seed]) return { id: pq[seed].winner ?? null, waiting: pq[seed].winner == null };
      return { id: F.rs.seeds[seed - 1] ?? null };
    });
  }
  // Freilos-Spiele, deren Gegner (noch) fehlt, nie aufrufen
  out.forEach((m) => { m.call = F.calls[m.id] || null; });
  return out;
}

// ---------- Board-Zuteilung ----------

function calledIds(st, finalsList) {
  return [
    ...st.group.filter((m) => m.status === 'called').map((m) => m.id),
    ...(finalsList || []).filter((m) => m.call && !m.winner).map((m) => m.id),
  ];
}

function busyPlayers(st, finalsList) {
  const busy = new Set();
  st.group.filter((m) => m.status === 'called').forEach((m) => { busy.add(m.a); busy.add(m.b); });
  (finalsList || []).filter((m) => m.call && !m.winner).forEach((m) => { busy.add(m.a); busy.add(m.b); });
  // Wer gerade Schiri ist, wird nicht zu einem eigenen Spiel aufgerufen
  for (const id of calledIds(st, finalsList)) {
    const l = (st.live || {})[id];
    if (l && typeof l.schiri === 'string') busy.add(l.schiri);
  }
  return busy;
}

function occupiedBoards(st, finalsList) {
  const occ = new Map();
  st.group.filter((m) => m.status === 'called' && m.board).forEach((m) => occ.set(m.board, m.id));
  (finalsList || []).filter((m) => m.call && !m.winner).forEach((m) => occ.set(m.call.board, m.id));
  return occ;
}

function callMatch(st, id, board, finalsList) {
  const occ = occupiedBoards(st, finalsList);
  if (occ.has(board) && occ.get(board) !== id) throw new Error(`Board ${board} ist belegt.`);
  const fl = finalsList || resolveFinals(st);
  const already = calledIds(st, fl).includes(id);
  const g = st.group.find((m) => m.id === id);
  if (g) { g.status = 'called'; g.board = board; g.calledAt = Date.now(); }
  else {
    if (!st.finals) throw new Error('Spiel nicht gefunden.');
    st.finals.calls[id] = { board, at: Date.now() };
  }
  if (!already || !(st.live || {})[id]) startLive(st, id, board, fl);
}

function uncallMatch(st, id) {
  if (st.live) delete st.live[id];
  const g = st.group.find((m) => m.id === id);
  if (g && g.status === 'called') { g.status = 'pending'; g.board = null; g.reported = null; return; }
  if (st.finals) delete st.finals.calls[id];
}

// ---------- Board-Tablet: Schiri und Live-Scoring ----------

function matchInfo(st, id, finalsList) {
  const g = st.group.find((m) => m.id === id);
  if (g) return { a: g.a, b: g.b, kind: 'legs', target: 2 };
  const f = (finalsList || resolveFinals(st)).find((m) => m.id === id);
  return f ? { a: f.a, b: f.b, kind: f.kind, target: f.target } : null;
}

// Kann der Verlierer des vorigen Spiels jetzt Schiri sein?
function schiriAvailable(pid, finalsList, busy) {
  if (!pid || pid === BYE || busy.has(pid)) return false;
  // In den Finalrunden schreibt nicht, wer noch ein Spiel vor sich hat (z. B. Spiel um Platz 3)
  return !(finalsList || []).some((m) => !m.winner && !m.walkover && [m.a, m.b, m.aKnown, m.bKnown].includes(pid));
}

function startLive(st, id, board, finalsList) {
  const info = matchInfo(st, id, finalsList);
  if (!info) return;
  st.live = st.live || {};
  delete st.live[id];
  const busy = busyPlayers(st, finalsList);
  const cand = (st.lastLoser || {})[board];
  const schiri = cand && cand !== info.a && cand !== info.b && schiriAvailable(cand, finalsList, busy) ? cand : null;
  st.live[id] = { board, a: info.a, b: info.b, schiri, ok: { a: false, b: false }, starter: null, visits: [], endOk: { a: false, b: false }, seq: 0 };
}

// Eine Eingabe vom Tablet. Gibt {result} zurück, wenn das Spiel damit gewertet werden soll.
function liveOp(st, id, body, rng = Math.random) {
  const fl = resolveFinals(st);
  const info = matchInfo(st, id, fl);
  if (!info || !info.a || !info.b) throw new Error('Spiel nicht gefunden.');
  const l = (st.live || {})[id];
  if (!l || l.a !== info.a || l.b !== info.b) throw new Error('Für dieses Spiel läuft kein Scoring. Seite neu laden.');
  if (body.seq !== l.seq) { const e = new Error('Der Spielstand hat sich geändert und wird neu geladen.'); e.conflict = true; throw e; }
  let out = {};
  switch (body.op) {
    case 'ok':
      if (body.who !== 'a' && body.who !== 'b') throw new Error('Spieler fehlt.');
      if (l.starter) throw new Error('Es wurde schon gelost.');
      l.ok[body.who] = body.value !== false;
      break;
    case 'draw':
      if (!l.ok.a || !l.ok.b) throw new Error('Erst müssen beide Spieler OK tippen.');
      if (l.starter) throw new Error('Es wurde schon gelost.');
      l.starter = rng() < 0.5 ? 'a' : 'b';
      break;
    case 'starter':
      // Schiri überstimmt das Los (z. B. weil ausgebullt wurde) – nur vor der ersten Aufnahme
      if (body.who !== 'a' && body.who !== 'b') throw new Error('Spieler fehlt.');
      if (!l.ok.a || !l.ok.b) throw new Error('Erst müssen beide Spieler OK tippen.');
      if (l.visits.length) throw new Error('Das Spiel läuft schon – der Anwurf lässt sich nicht mehr ändern.');
      l.starter = body.who;
      break;
    case 'visit': {
      const darts = Array.isArray(body.darts) ? body.darts.map((d) => (Array.isArray(d) ? [Number(d[0]), Number(d[1])] : d)) : null;
      Scoring.checkVisit(l, info, darts);
      l.visits.push(darts);
      l.endOk = { a: false, b: false };
      break;
    }
    case 'undo':
      if (!l.visits.length) throw new Error('Es gibt nichts rückgängig zu machen.');
      l.visits.pop();
      l.endOk = { a: false, b: false };
      break;
    case 'endok': {
      // Beide Spieler bestätigen das Endergebnis (wie die Anwesenheit bei der Begrüßung); sind beide da, wird gewertet
      if (body.who !== 'a' && body.who !== 'b') throw new Error('Spieler fehlt.');
      const r = Scoring.replay(l, info);
      if (!r.done) throw new Error('Das Spiel ist noch nicht zu Ende.');
      l.endOk = { a: false, b: false, ...(l.endOk || {}), [body.who]: body.value !== false };
      if (l.endOk.a && l.endOk.b) out = { result: Scoring.result(r) };
      break;
    }
    case 'finish': {
      const r = Scoring.replay(l, info);
      if (!r.done) throw new Error('Das Spiel ist noch nicht zu Ende.');
      if (!(l.endOk && l.endOk.a && l.endOk.b)) throw new Error('Beide Spieler müssen das Ergebnis bestätigen.');
      out = { result: Scoring.result(r) };
      break;
    }
    case 'manual':
      out = { result: validateResult(info.kind, info.target, body) };
      l.manual = true;
      break;
    default:
      throw new Error('Unbekannte Aktion.');
  }
  l.seq++;
  return out;
}

// Einblendung für Live-Ansichten und Beamer: was die letzte Aufnahme an einem Board gebracht hat
function visitEvent(st, id) {
  const l = (st.live || {})[id];
  if (!l || !l.visits.length) return null;
  const info = matchInfo(st, id);
  const before = Scoring.replay({ ...l, visits: l.visits.slice(0, -1) }, info);
  const after = Scoring.replay(l, info);
  const p = before.toThrow;
  const darts = l.visits[l.visits.length - 1];
  const pid = l[p], full = pname(st, pid);
  const ev = { board: l.board, matchId: id, kind: info.kind, who: p, nBefore: l.visits.length - 1, name: full.split(' ')[0], fullName: full,
    opponent: pname(st, l[p === 'a' ? 'b' : 'a']), darts: darts.map(Scoring.dartLabel), done: after.done };
  if (info.kind === 'shootout') return { ...ev, score: darts.reduce((s, d) => s + Scoring.dartScore(d), 0), total: after.sum[p] };
  const v = Scoring.evalX01Visit(darts, before.rest[p]);
  return { ...ev, score: v.score, bust: v.bust, finish: v.finish, checkout: v.finish ? before.rest[p] : null, rest: v.restAfter,
    legsA: after.legsA, legsB: after.legsB, legsMe: p === 'a' ? after.legsA : after.legsB, legsOpp: p === 'a' ? after.legsB : after.legsA };
}

// Kurzname für die LED-Laufschrift: „Vorname N.“
function shortName(st, pid) {
  const parts = pname(st, pid).trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

// Live-Stand des Champions-Finales für die LED-Laufschrift; null, solange es nicht aufgerufen ist.
// done = entschieden (dann Legs aus dem Ergebnis, winner 'a'/'b'); n180 = Zahl der 180er im Spiel
function finaleLive(st, finalsList) {
  const fl = finalsList || resolveFinals(st);
  const m = fl.find((x) => x.tree === 'cf' && x.short === 'F' && !x.third);
  if (!m || !m.a || !m.b || (!m.call && !m.winner)) return null;
  const out = { a: shortName(st, m.a), b: shortName(st, m.b), la: 0, lb: 0, ra: 501, rb: 501, turn: '', n180: 0, done: false, winner: '' };
  const l = (st.live || {})[m.id];
  if (l && l.a === m.a && l.b === m.b && l.starter) {
    try {
      const r = Scoring.replay(l, { kind: 'legs', target: m.target });
      Object.assign(out, { la: r.legsA, lb: r.legsB, ra: r.rest.a, rb: r.rest.b, turn: r.toThrow || '' });
      out.n180 = r.legs.reduce((n, leg) => n + leg.visits.filter((v) => v.score === 180).length, 0);
    } catch { /* ungültige Aufnahmen: Grundstand zeigen */ }
  }
  if (m.winner) {
    out.done = true; out.turn = ''; out.winner = m.winner === m.a ? 'a' : 'b';
    if (m.result) { out.la = m.result.legsA; out.lb = m.result.legsB; }
  } else if (!m.call) return null;
  return out;
}

// Sieger eines Finalbaums ('cf' Turniersieger, 'rs' Rising Star) als Spieler-ID oder null
function treeWinner(st, tree, finalsList) {
  const fl = finalsList || resolveFinals(st);
  const m = fl.find((x) => x.tree === tree && x.short === 'F' && !x.third);
  return (m && m.winner) || null;
}
const risingStar = (st, fl) => treeWinner(st, 'rs', fl);
const champion = (st, fl) => treeWinner(st, 'cf', fl);

function setSchiri(st, id, body) {
  const l = (st.live || {})[id];
  if (!l) throw new Error('Spiel läuft nicht.');
  if (body.playerId) {
    if (!st.players.some((p) => p.id === body.playerId)) throw new Error('Spieler nicht gefunden.');
    if (body.playerId === l.a || body.playerId === l.b) throw new Error('Ein Spieler kann nicht sein eigenes Spiel schreiben.');
    l.schiri = body.playerId;
  } else if (body.name && String(body.name).trim()) l.schiri = { name: String(body.name).trim().slice(0, 60) };
  else l.schiri = null;
}

function resetLive(st, id) {
  const l = (st.live || {})[id];
  if (!l) throw new Error('Spiel läuft nicht.');
  Object.assign(l, { ok: { a: false, b: false }, starter: null, visits: [], endOk: { a: false, b: false }, manual: false, seq: l.seq + 1 });
}

const schiriName = (st, s) => (s == null ? null : typeof s === 'string' ? pname(st, s) : s.name);

// Kompakter Live-Stand für Beamer, Zuschauer und Admin
function liveSummary(st, id, info) {
  const l = (st.live || {})[id];
  if (!l || l.a !== info.a || l.b !== info.b) return null;
  let r;
  try { r = Scoring.replay(l, info); } catch { return null; }
  const base = { schiri: schiriName(st, l.schiri), schiriId: typeof l.schiri === 'string' ? l.schiri : null, ok: l.ok, starter: l.starter, toThrow: r.toThrow, done: r.done, endOk: l.endOk || { a: false, b: false }, manual: !!l.manual };
  // Letzte Aufnahme mit den einzelnen Pfeilen (für die Treffer auf der Dartscheibe)
  if (l.visits.length) {
    const before = Scoring.replay({ ...l, visits: l.visits.slice(0, -1) }, info);
    const who = before.toThrow, darts = l.visits[l.visits.length - 1];
    const v = info.kind === 'shootout' ? { score: darts.reduce((q, d) => q + Scoring.dartScore(d), 0) } : Scoring.evalX01Visit(darts, before.rest[who], info.out);
    base.lastVisit = { who, darts, score: v.score, bust: !!v.bust, finish: !!v.finish, n: l.visits.length };
  }
  if (info.kind === 'shootout') {
    const last = { a: null, b: null };
    const lastDarts = { a: null, b: null };
    r.visits.forEach((v) => { last[v.p] = v.score; lastDarts[v.p] = v.darts; });
    // Shootout-Average: Punkte pro Aufnahme (3 Pfeile)
    const avg = (q) => (r.count[q] ? Math.round((r.sum[q] / r.count[q]) * 100) / 100 : null);
    return { ...base, scoreA: r.scoreA, scoreB: r.scoreB, countA: r.count.a, countB: r.count.b, extra: r.extra, last, lastDarts, visits: { a: r.count.a, b: r.count.b }, avgA: avg('a'), avgB: avg('b') };
  }
  const lv = (v) => (v ? (v.bust ? 'Bust' : v.score) : null);
  return { ...base, legsA: r.legsA, legsB: r.legsB, restA: r.rest.a, restB: r.rest.b, avgA: r.darts.a ? r.avgA : null, avgB: r.darts.b ? r.avgB : null, last: { a: lv(r.lastVisit.a), b: lv(r.lastVisit.b) },
    // die einzelnen Pfeile dazu (Infoscreen: „zuletzt 48: S18 - S20 - S10“)
    lastDarts: { a: r.lastVisit.a ? r.lastVisit.a.darts : null, b: r.lastVisit.b ? r.lastVisit.b.darts : null },
    visits: { a: r.legVisits.a, b: r.legVisits.b } };
}

// Aufrufe von Finalspielen, deren Paarung sich durch eine Korrektur geändert hat (oder die wieder
// auf einen Gegner warten), zurücknehmen – sonst hängt das Board mit falschen Spielern.
function dropStaleCalls(st) {
  if (!st.finals) return [];
  const dropped = [];
  for (const m of resolveFinals(st)) {
    if (!m.call || m.winner) continue;
    const l = (st.live || {})[m.id];
    if (m.waiting || !m.a || !m.b || (l && (l.a !== m.a || l.b !== m.b))) {
      uncallMatch(st, m.id);
      dropped.push(m.id);
    }
  }
  return dropped;
}

// Ruft automatisch Spiele auf freie Boards auf.
function autoAssign(st) {
  dropStaleCalls(st);
  if (!st.settings.autoCall) return [];
  const called = [];
  for (let guard = 0; guard < 64; guard++) {
    const fl = resolveFinals(st);
    const occ = occupiedBoards(st, fl);
    const free = [];
    for (let b = 1; b <= st.settings.boards; b++) if (!occ.has(b)) free.push(b);
    if (!free.length) break;
    const busy = busyPlayers(st, fl);
    // Der letzte Verlierer eines freien Boards soll dort gleich Schiri sein – nicht selbst aufrufen,
    // außer es gibt sonst kein Spiel
    const reserved = new Set(free.map((b) => (st.lastLoser || {})[b]).filter((p) => schiriAvailable(p, fl, busy)));
    const notRes = (m) => !reserved.has(m.a) && !reserved.has(m.b);
    let cand = null;
    if (st.phase === 'group') {
      const ready = st.group.filter((m) => m.status === 'pending' && !busy.has(m.a) && !busy.has(m.b));
      cand = ready.find(notRes) || ready[0] || null;
    } else if (st.phase === 'finals') {
      const open = fl.filter((m) => !m.waiting && !m.walkover && !m.winner && !m.call && m.a && m.b && !busy.has(m.a) && !busy.has(m.b));
      // Champions vor Rising Stars innerhalb gleicher Runde; Vorqualifikation früh
      open.sort((x, y) => (x.roundIdx - y.roundIdx) || ((x.tree === 'cf' ? 0 : 1) - (y.tree === 'cf' ? 0 : 1)) || (x.idx - y.idx));
      // Finale erst, wenn das Spiel um Platz 3 fertig ist (Finale als Höhepunkt zuletzt)
      const eligible = open.filter((m) => !(m.target === 3 && fl.some((o) => o.tree === m.tree && o.third && !o.winner && !o.walkover)));
      cand = eligible.find(notRes) || eligible[0] || null;
    }
    if (!cand) break;
    callMatch(st, cand.id, free[0], fl);
    called.push(cand.id);
  }
  return called;
}

// ---------- Ergebnisse ----------

function validateResult(kind, target, r) {
  if (kind === 'shootout') {
    const a = Number(r.scoreA), b = Number(r.scoreB);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 900 || b > 900) throw new Error('Punkte müssen zwischen 0 und 900 liegen.');
    if (a === b) throw new Error('Gleichstand: Bitte je 3 weitere Pfeile werfen und die neuen Summen eintragen.');
    return { scoreA: a, scoreB: b };
  }
  const la = Number(r.legsA), lb = Number(r.legsB), ra = Number(r.restA || 0), rb = Number(r.restB || 0);
  const ok = Number.isInteger(la) && Number.isInteger(lb) && ((la === target && lb < target) || (lb === target && la < target));
  if (!ok) throw new Error(`Ein Spieler muss genau ${target} Legs haben, der andere weniger.`);
  if (![ra, rb].every((x) => Number.isInteger(x) && x >= 0 && x <= 501 * target)) throw new Error('Restpunkte ungültig.');
  if (la === target && ra > 0 && lb === 0) throw new Error('Der Sieger hat kein Leg verloren – seine Restpunkte müssen 0 sein.');
  if (lb === target && rb > 0 && la === 0) throw new Error('Der Sieger hat kein Leg verloren – seine Restpunkte müssen 0 sein.');
  if (lb > 0 && ra === 0 && la < target) { /* erlaubt: z. B. Rest 0 nicht möglich, aber tolerant */ }
  const out = { legsA: la, legsB: lb, restA: ra, restB: rb };
  // Reste pro Leg (vom Tablet-Scoring) nur übernehmen, wenn sie zum Ergebnis passen
  const lr = r.legRests;
  if (Array.isArray(lr) && lr.length === la + lb && lr.every((x) => Array.isArray(x) && x.length === 2 && x.every((v) => Number.isInteger(v) && v >= 0 && v <= 501) && (x[0] === 0) !== (x[1] === 0))
    && lr.filter((x) => x[0] === 0).length === la && lr.reduce((s, x) => s + x[0], 0) === ra && lr.reduce((s, x) => s + x[1], 0) === rb) {
    out.legRests = lr.map((x) => [x[0], x[1]]);
  }
  return out;
}

function applyResult(st, id, input, source) {
  const g = st.group.find((m) => m.id === id);
  if (g) {
    if (g.a === BYE || g.b === BYE) throw new Error('Freilos-Spiel.');
    g.result = validateResult('legs', 2, input);
    if (g.status === 'called' && g.board) rememberLoser(st, g.board, g.result.legsA > g.result.legsB ? g.b : g.a);
    g.status = 'done'; g.doneAt = Date.now(); g.reported = null; g.source = source;
    logResult(st, `${pname(st, g.a)} ${g.result.legsA}:${g.result.legsB} ${pname(st, g.b)}`);
    return;
  }
  const fl = resolveFinals(st);
  const m = fl.find((x) => x.id === id);
  if (!m) throw new Error('Spiel nicht gefunden.');
  if (!m.a || !m.b || m.waiting) throw new Error('Paarung steht noch nicht fest.');
  const r = validateResult(m.kind, m.target, input);
  st.finals.results[id] = { ...r, a: m.a, b: m.b, at: Date.now(), source };
  if (m.call) {
    const aw = m.kind === 'shootout' ? r.scoreA > r.scoreB : r.legsA > r.legsB;
    rememberLoser(st, m.call.board, aw ? m.b : m.a);
  }
  delete st.finals.calls[id];
  const txt = m.kind === 'shootout' ? `${r.scoreA}:${r.scoreB}` : `${r.legsA}:${r.legsB}`;
  logResult(st, `${m.treeLabel} ${m.short}: ${pname(st, m.a)} ${txt} ${pname(st, m.b)}`);
  if (m.target === 3 && m.tree === 'cf') {
    const w = r.legsA > r.legsB ? m.a : m.b;
    logResult(st, `Champion 2026: ${pname(st, w)}!`);
  }
  const after = resolveFinals(st);
  if (after.every((x) => x.winner || x.walkover)) st.phase = 'done';
}

function rememberLoser(st, board, pid) {
  st.lastLoser = st.lastLoser || {};
  st.lastLoser[board] = pid;
}

function clearResult(st, id) {
  const g = st.group.find((m) => m.id === id);
  if (g) { if (g.result && g.result.bye) return; g.result = null; g.status = 'pending'; g.board = null; return; }
  if (st.finals) { delete st.finals.results[id]; if (st.phase === 'done') st.phase = 'finals'; }
}

function logResult(st, text) {
  st.log.unshift({ t: Date.now(), text });
  st.log = st.log.slice(0, 200);
}

// ---------- Lauftext ----------

function tickerText(st) {
  const parts = [], on = { nachricht: true, aufrufe: true, ergebnisse: true, ...st.settings.tickerParts };
  if (on.nachricht && st.settings.tickerMessage) parts.push(st.settings.tickerMessage);
  const fl = resolveFinals(st);
  const calls = [];
  const sch = (id) => { const n = schiriName(st, ((st.live || {})[id] || {}).schiri); return n ? ` (Schiri: ${n})` : ''; };
  st.group.filter((m) => m.status === 'called').forEach((m) => calls.push([m.board, `${pname(st, m.a)} – ${pname(st, m.b)}${sch(m.id)}`]));
  fl.filter((m) => m.call && !m.winner).forEach((m) => calls.push([m.call.board, `${m.short}: ${pname(st, m.a)} – ${pname(st, m.b)}${sch(m.id)}`]));
  if (on.aufrufe) calls.sort((x, y) => x[0] - y[0]).forEach(([b, t]) => parts.push(`Board ${b}: ${t}`));
  if (on.ergebnisse) st.log.slice(0, 6).forEach((l) => parts.push(l.text));
  return parts.join('   +++   '); // leer = auf der Laufschrift nur der Hintergrund
}

// Details eines fertigen Spiels für die Turnierleitung: woher das Ergebnis kam, Schiri, Anwurf, Average
function matchDetail(st, id, info, source, at) {
  const d = { at: at || null, source: source || null, via: null };
  const l = (st.live || {})[id];
  if (source === 'admin') d.via = 'Turnierleitung';
  else if (/^board\d+$/.test(source || '')) d.via = `${l && l.manual ? 'Notfall-Eingabe' : 'Tablet'} Board ${source.slice(5)}`;
  else if (source === 'demo') d.via = 'Testmodus';
  else if (source) d.via = source;
  if (l && l.a === info.a && l.b === info.b) {
    d.schiri = schiriName(st, l.schiri);
    if (l.starter && !l.manual) {
      try {
        const r = Scoring.replay(l, info);
        d.starter = l.starter;
        if (info.kind !== 'shootout') { d.avgA = r.avgA; d.avgB = r.avgB; }
        d.visits = l.visits.length;
      } catch { /* ältere Daten */ }
    }
  }
  return d;
}

// ---------- Öffentliche Sicht ----------

function publicView(st, opts = {}) {
  const fl = resolveFinals(st);
  const P = (id) => (id == null ? null : { id, name: pname(st, id), startNr: id === BYE ? null : startNr(st, id) });
  const group = st.group.map((m) => ({
    id: m.id, round: m.round, num: m.num, a: P(m.a), b: P(m.b), status: m.status, board: m.board,
    result: m.result, reported: opts.admin ? m.reported || null : !!m.reported, calledAt: m.calledAt || null,
    live: m.status === 'called' ? liveSummary(st, m.id, { a: m.a, b: m.b, kind: 'legs', target: 2 }) : null,
    detail: opts.admin && m.status === 'done' && m.result && !m.result.bye ? matchDetail(st, m.id, { a: m.a, b: m.b, kind: 'legs', target: 2 }, m.source, m.doneAt) : undefined,
  }));
  const finals = fl.map((m) => ({
    id: m.id, tree: m.tree, treeLabel: m.treeLabel, roundIdx: m.roundIdx, idx: m.idx, roundName: m.roundName, short: m.short,
    kind: m.kind, target: m.target, third: !!m.third, a: P(m.a), b: P(m.b), seedA: m.seedA || null, seedB: m.seedB || null,
    waiting: !!m.waiting, walkover: !!m.walkover, winner: m.winner || null, result: m.result || null,
    board: m.call ? m.call.board : null, reported: opts.admin ? (st.finals.reports || {})[m.id] || null : !!(st.finals.reports || {})[m.id],
    calledAt: m.call ? m.call.at : null, live: m.call && !m.winner ? liveSummary(st, m.id, m) : null,
    detail: opts.admin && m.result ? matchDetail(st, m.id, m, m.result.source, m.result.at) : undefined,
  }));
  return {
    settings: { name: st.settings.name, boards: st.settings.boards, groupRounds: st.settings.groupRounds, beamerSeconds: st.settings.beamerSeconds, beamerMode: st.settings.beamerMode || 'boards', beamerBoards: st.settings.beamerBoards || [], requireConfirm: st.settings.requireConfirm, ton: st.settings.ton },
    phase: st.phase,
    drawAt: st.phase === 'setup' ? null : st.drawAt || null, serverNow: Date.now(),
    players: st.players.map((p) => ({ id: p.id, name: p.name, startNr: p.startNr, checkedIn: opts.admin ? p.checkedIn : undefined, sub: !!p.sub })),
    group, finals,
    standings: st.phase === 'setup' ? [] : standings(st),
    champSize: st.finals ? st.finals.champ.size : null,
    // Trennlinie Champions / Rising Stars in der Tabelle (vor den Finals: voraussichtlich)
    tie: (() => { const t = cutTie(st); return t && { ...t, names: Object.fromEntries(t.ids.map((id) => [id, pname(st, id)])) }; })(),
    champCut: st.finals ? st.finals.champ.size : st.phase === 'setup' ? null : champSizeFor(st, st.players.filter((p) => p.startNr && !p.sub).length),
    log: st.log.slice(0, 30),
    ticker: tickerText(st),
  };
}

module.exports = {
  BYE, defaultState, circlePairings, drawAndCreateGroup, standings, seedOrder, createFinals, resolveFinals,
  autoAssign, callMatch, uncallMatch, applyResult, clearResult, validateResult, tickerText, publicView, pname, logResult,
  matchInfo, liveOp, visitEvent, setSchiri, finaleLive, risingStar, champion, shortName, resetLive, schiriName, dropStaleCalls, cutTie, addTiebreakRound,
};
