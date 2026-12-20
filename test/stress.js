'use strict';
// Stresstest: spielt viele zufällige Turniere durch und prüft nach jedem Schritt die Regeln unabhängig nach.
// Absichtlich viele Sonderfälle: Gleichstand an der Grenze (auch mehrfach im Stechen), ungerade Zahlen,
// Ersatzspieler, wenige/viele Boards, kleine Felder mit Freilosen, Korrekturen in Vorrunde und Finals,
// zurückgenommene Aufrufe, Notfall-Eingaben, Neustart (Speichern/Laden) mitten im Turnier.
// Aufruf: node test/stress.js [Anzahl Turniere] [Start-Seed]
const L = require('../src/logic');
const S = require('../src/scoring');
const Demo = require('../src/demo');

const COUNT = Number(process.argv[2]) || 200;
const SEED0 = Number(process.argv[3]) || 1;

function mkRng(seed) { let s = (seed * 7919) % 2147483647 || 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

let ctx = '';
const fail = (msg) => { throw new Error(`[${ctx}] ${msg}`); };
const stats = { turniere: 0, spiele: 0, nachgerechnet: 0, live: 0, notfall: 0, stechen: 0, stechenRunden: 0, stechenNochmal: 0, korrekturF: 0, korrekturG: 0, aufrufZurueck: 0, neustart: 0, freilosG: 0, freilosF: 0, vq: 0, ohneFinale: 0, extra: 0, keyWechsel: 0 };

// ---------- Ergebnis-Generator ----------
// tieMode: wenige mögliche Ergebnisse → viele exakt gleiche Bilanzen
function legsResult(rng, target, tieMode) {
  const loserLegs = Math.floor(rng() * target);
  const legs = []; // [restA, restB] pro Leg, Sieger A
  for (let i = 0; i < target; i++) legs.push([0, tieMode ? 100 : 2 + Math.floor(rng() * 350)]);
  for (let i = 0; i < loserLegs; i++) legs.push([tieMode ? 100 : 2 + Math.floor(rng() * 350), 0]);
  for (let i = legs.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [legs[i], legs[j]] = [legs[j], legs[i]]; }
  const r = { legsA: target, legsB: loserLegs, restA: legs.reduce((s, x) => s + x[0], 0), restB: legs.reduce((s, x) => s + x[1], 0) };
  if (rng() < 0.5) r.legRests = legs;
  if (rng() < 0.5) return r;
  // gespiegelt: B gewinnt
  return { legsA: r.legsB, legsB: r.legsA, restA: r.restB, restB: r.restA, ...(r.legRests ? { legRests: r.legRests.map(([x, y]) => [y, x]) } : {}) };
}
function shootResult(rng, tieMode) {
  const a = tieMode ? 200 + Math.floor(rng() * 3) : Math.floor(rng() * 400);
  let b = tieMode ? 200 + Math.floor(rng() * 3) : Math.floor(rng() * 400);
  if (a === b) b = a + 1;
  return { scoreA: a, scoreB: b };
}

// ---------- Unabhängige Nachrechnung ----------
function myTable(st) {
  const rows = {};
  st.players.filter((p) => p.startNr).forEach((p) => { rows[p.id] = { id: p.id, sub: !!p.sub, nr: p.startNr, w: 0, ld: 0, sd: 0, played: 0 }; });
  for (const m of st.group) {
    if (m.status !== 'done') continue;
    const r = m.result;
    for (const [me, op, lf, la, rf, ra] of [[m.a, m.b, r.legsA, r.legsB, r.restA, r.restB], [m.b, m.a, r.legsB, r.legsA, r.restB, r.restA]]) {
      if (!rows[me]) continue;
      const x = rows[me]; x.played++; if (lf > la) x.w++; x.ld += lf - la; x.sd += (ra || 0) - (rf || 0);
      void op;
    }
  }
  return Object.values(rows);
}

function checkStandings(st) {
  const tab = L.standings(st);
  const mine = Object.fromEntries(myTable(st).map((r) => [r.id, r]));
  let sum = 0;
  tab.forEach((r, i) => {
    const m = mine[r.id];
    if (!m || m.w !== r.wins || m.ld !== r.legDiff || m.sd !== r.scoreDiff || m.played !== r.played) fail(`Tabelle falsch für ${r.id}: ${JSON.stringify(r)} vs ${JSON.stringify(m)}`);
    if (r.wins + r.losses !== r.played) fail('Siege+Niederlagen ≠ Spiele');
    sum += r.scoreDiff;
    if (i === 0) return;
    const p = tab[i - 1];
    if (p.sub && !r.sub) fail('Ersatzspieler vor Wertungsspieler');
    if (p.sub !== r.sub) return;
    const key = (x) => [x.wins, x.legDiff, x.scoreDiff];
    const a = key(p), b = key(r);
    for (let k = 0; k < 3; k++) {
      if (a[k] > b[k]) return;
      if (a[k] < b[k]) fail(`Tabelle falsch sortiert: Platz ${i} ${a} vor ${b}`);
    }
    // ganz gleich: Startnummer, außer das Stechen hat umsortiert
    if (!(p.tie && r.tie) && p.startNr > r.startNr) fail(`Gleichstand nicht nach Startnummer: ${p.startNr} vor ${r.startNr}`);
  });
  // Scoredifferenz ist ein Nullsummenspiel (Freilose zählen 0)
  if (sum !== 0) fail(`Summe Scoredifferenz ${sum} ≠ 0`);
  const ranks = tab.filter((r) => !r.sub).map((r) => r.rank);
  if (ranks.some((x, i) => x !== i + 1)) fail('Ränge nicht fortlaufend');
  return tab;
}

// Belegung der Boards, Spieler und Schiris
function checkCalls(st, opts) {
  const fl = L.resolveFinals(st);
  const calledG = st.group.filter((m) => m.status === 'called');
  const calledF = fl.filter((m) => m.call && !m.winner);
  const boards = new Set(), players = new Set(), schiris = new Set();
  for (const m of [...calledG, ...calledF]) {
    const b = m.board || m.call.board;
    if (!(b >= 1 && b <= st.settings.boards)) fail(`Board ${b} außerhalb 1..${st.settings.boards}`);
    if (boards.has(b)) fail(`Board ${b} doppelt belegt`);
    boards.add(b);
    for (const p of [m.a, m.b]) {
      if (!p || p === L.BYE) fail(`Aufruf ohne Gegner ${m.id}`);
      if (players.has(p)) fail(`Spieler ${p} in zwei Spielen gleichzeitig`);
      players.add(p);
    }
    if (m.waiting) fail(`wartendes Spiel aufgerufen ${m.id}`);
    const l = st.live[m.id];
    if (!l) fail(`kein Live-Stand für ${m.id}`);
    if (l.a !== m.a || l.b !== m.b) fail(`Live-Stand mit falscher Paarung ${m.id}`);
  }
  for (const m of [...calledG, ...calledF]) {
    const s = st.live[m.id].schiri;
    if (typeof s !== 'string') continue;
    if (s === m.a || s === m.b) fail('Schiri spielt im eigenen Spiel');
    if (players.has(s) && !opts.manualSchiri) fail(`Schiri ${s} spielt gerade selbst`);
    if (schiris.has(s) && !opts.manualSchiri) fail(`Schiri ${s} an zwei Boards`);
    schiris.add(s);
  }
  // Finale erst nach dem Spiel um Platz 3
  for (const m of calledF) {
    if (m.target === 3 && m.tree === 'cf') {
      const p3 = fl.find((x) => x.tree === 'cf' && x.third);
      if (p3 && !p3.winner && !p3.walkover) fail('Finale aufgerufen, obwohl Spiel um Platz 3 offen');
    }
  }
  // Kein Leerlauf: Ist ein Board frei, darf kein spielbares Spiel liegen bleiben
  if (st.settings.autoCall && boards.size < st.settings.boards) {
    const busy = new Set([...players, ...schiris]);
    let ready = [];
    if (st.phase === 'group') ready = st.group.filter((m) => m.status === 'pending' && !busy.has(m.a) && !busy.has(m.b));
    if (st.phase === 'finals') {
      ready = fl.filter((m) => !m.waiting && !m.walkover && !m.winner && !m.call && m.a && m.b && !busy.has(m.a) && !busy.has(m.b))
        .filter((m) => !(m.target === 3 && fl.some((o) => o.tree === m.tree && o.third && !o.winner && !o.walkover)));
    }
    if (ready.length) fail(`Leerlauf: Board frei, aber ${ready[0].id} spielbar`);
  }
  return { fl, called: [...calledG.map((m) => m.id), ...calledF.map((m) => m.id)] };
}

function checkGroupDraw(st, rounds) {
  const seen = new Set(), count = {}, byes = {};
  for (const m of st.group) {
    const k = [m.a, m.b].sort().join('-');
    if (seen.has(k)) fail('Doppelbegegnung ' + k);
    seen.add(k);
    for (const p of [m.a, m.b]) count[p] = (count[p] || 0) + 1;
    if (m.b === L.BYE) { byes[m.a] = (byes[m.a] || 0) + 1; stats.freilosG++; }
    if (m.a === L.BYE) fail('Freilos auf Seite A');
  }
  const ps = st.players.filter((p) => p.checkedIn);
  const n = ps.length + (ps.length % 2);
  const r = Math.min(rounds, n - 1);
  for (const p of ps) {
    if (count[p.id] !== r) fail(`${p.id} hat ${count[p.id]} Spiele statt ${r}`);
    if ((byes[p.id] || 0) > 1) fail(`${p.id} hat ${byes[p.id]} Freilose`);
  }
  const nrs = ps.map((p) => p.startNr).sort((x, y) => x - y);
  if (nrs.some((x, i) => x !== i + 1)) fail('Startnummern nicht 1..N');
}

// Stechen: Erwartung unabhängig aus der Tabelle bestimmen
function expectTie(st) {
  const tab = L.standings(st, { raw: true }).filter((r) => !r.sub);
  const N = tab.length;
  let cs = st.settings.championsSize || (N >= 40 ? 32 : 16);
  if (N < cs) { cs = 1; while (cs < Math.max(2, N)) cs *= 2; }
  if (N <= cs) return null;
  const same = (x, y) => x.wins === y.wins && x.legDiff === y.legDiff && x.scoreDiff === y.scoreDiff;
  if (!same(tab[cs - 1], tab[cs])) return null;
  return { cs, ids: tab.filter((r) => same(r, tab[cs - 1])).map((r) => r.id) };
}

function checkFinalsCreated(st, tab) {
  const F = st.finals;
  const real = tab.filter((r) => !r.sub);
  const N = real.length;
  const cs = F.champ.size;
  if (cs & (cs - 1)) fail('Champions-Größe keine Zweierpotenz');
  if (!st.settings.championsSize) {
    const exp = N >= 40 ? 32 : 16;
    if (cs !== (N < exp ? (() => { let p = 1; while (p < Math.max(2, N)) p *= 2; return p; })() : exp)) fail(`Champions-Größe ${cs} bei ${N} Spielern`);
  }
  const top = real.slice(0, cs).map((r) => r.id);
  if (JSON.stringify(F.champ.seeds) !== JSON.stringify(top)) fail('Setzliste Champions ≠ Tabelle');
  const rest = real.slice(cs).map((r) => r.id);
  const inRs = F.rs ? [...F.rs.seeds, ...F.rs.playIn.flatMap((q) => [q.a, q.b]), ...(F.rs.extra || [])] : [];
  if (rest.length >= 2) {
    if (inRs.length !== rest.length || new Set(inRs).size !== rest.length || inRs.some((id) => !rest.includes(id))) fail('Rising Stars: nicht genau der Rest');
    if (F.rs.extra && F.rs.extra.length) stats.extra++;
    if (F.rs.playIn.length) {
      stats.vq++;
      // Vorqualifikation: die schlechter Platzierten spielen, die Besten haben direkt einen Platz
      const pq = new Set(F.rs.playIn.flatMap((q) => [q.a, q.b]));
      const firstPq = rest.findIndex((id) => pq.has(id));
      const ex = F.rs.extra || [];
      if (JSON.stringify(ex) !== JSON.stringify(rest.slice(rest.length - ex.length))) fail('Ohne Platz bleiben nicht die Letzten');
      if (rest.slice(firstPq, rest.length - ex.length).some((id) => !pq.has(id))) fail('Vorqualifikation nicht die unteren Plätze');
      // Vorqualifikation: Bester gegen Schlechtesten der Vorqualifikanten
      const pl = rest.slice(firstPq, rest.length - ex.length);
      F.rs.playIn.forEach((q, i) => { if (q.a !== pl[i] || q.b !== pl[pl.length - 1 - i]) fail('Vorqualifikation falsch gepaart'); });
      if (F.rs.seeds.length + F.rs.playIn.length !== F.rs.size) fail('Rising Stars Größe passt nicht');
    }
  } else if (F.rs) fail('Rising Stars mit < 2 Spielern');
  else stats.ohneFinale++;
}

function checkBracketEnd(st) {
  const fl = L.resolveFinals(st);
  if (st.phase !== 'done') fail('Turnier nicht fertig');
  if (fl.some((m) => !m.winner && !m.walkover)) fail('offenes Finalspiel');
  for (const tree of ['cf', 'rs']) {
    const ms = fl.filter((m) => m.tree === tree);
    if (!ms.length) continue;
    const F = tree === 'cf' ? st.finals.champ : st.finals.rs;
    const lost = {};
    for (const m of ms) {
      if (m.walkover) { if (m.a && m.b) fail('Freilos mit zwei Spielern'); if (m.winner) stats.freilosF++; continue; }
      if (!m.result) fail('Spiel ohne Ergebnis ' + m.id);
      if (m.third) continue;
      if (m.roundIdx === -1) { lost[m.loser] = (lost[m.loser] || 0) + 1; continue; }
      lost[m.loser] = (lost[m.loser] || 0) + 1;
      if (lost[m.loser] > 1) fail(`${m.loser} verliert zweimal in ${tree}`);
      // Wer verloren hat, taucht danach nicht mehr auf (außer Spiel um Platz 3)
      if (ms.some((o) => !o.third && o.roundIdx > m.roundIdx && (o.a === m.loser || o.b === m.loser))) fail(`${m.loser} spielt nach Niederlage weiter`);
      if (tree === 'cf' && m.result.legsA !== undefined && Math.max(m.result.legsA, m.result.legsB) !== m.target) fail('Legs ≠ Ziel');
    }
    if (tree === 'cf') {
      const nR = Math.log2(F.size);
      const seedOf = (id) => F.seeds.indexOf(id) + 1;
      for (const m of ms) {
        if (m.third || !m.a || !m.b) continue;
        const sa = seedOf(m.a), sb = seedOf(m.b);
        if (sa <= 2 && sb <= 2 && m.roundIdx !== nR - 1) fail('Platz 1 und 2 vor dem Finale');
        if (sa <= 4 && sb <= 4 && m.roundIdx < nR - 2) fail('Top 4 vor dem Halbfinale');
        if (m.roundIdx === 0 && m.seedA + m.seedB !== F.size + 1) fail('Erste Runde nicht n gegen size+1−n');
      }
      const fin = ms.find((m) => m.short === 'F');
      if (!fin || fin.target !== 3 || L.champion(st) !== fin.winner) fail('Champion falsch');
      const p3 = ms.find((m) => m.third);
      if (p3 && !p3.walkover && p3.result && fin.result && !st._korrF && p3.result.at > fin.result.at) fail('Platz 3 nach dem Finale');
      const live = L.finaleLive(st);
      if (fin.a && fin.b && fin.result && (!live || !live.done || live.winner !== (fin.winner === fin.a ? 'a' : 'b'))) fail('finaleLive nach Turnierende');
    } else {
      const fin = ms.find((m) => m.short === 'F');
      if (fin && L.risingStar(st) !== fin.winner) fail('Rising Star falsch');
    }
  }
}

// ---------- Eigene Nachrechnung eines Spiels aus den einzelnen Pfeilen ----------
// 501 Double-Out: Bust bei Rest < 0, Rest 1 oder 0 ohne Doppel (Bull 50 zählt als Doppel). Anwurf wechselt
// pro Leg, der Los-Gewinner beginnt Leg 1, 3, 5 (also auch das Entscheidungsleg).
// Restpunkte eines Spielers = Summe seiner Reste in den Legs, die er verloren hat.
function myReplay(l, kind, target) {
  const other = (p) => (p === 'a' ? 'b' : 'a');
  if (kind === 'shootout') {
    const sum = { a: 0, b: 0 }, cnt = { a: 0, b: 0 };
    let who = l.starter;
    for (const v of l.visits) { sum[who] += v.reduce((s, d) => s + d[0] * d[1], 0); cnt[who]++; who = other(who); }
    if (cnt.a !== cnt.b || cnt.a < 5 || sum.a === sum.b) fail('Shootout nachgerechnet nicht fertig');
    return { scoreA: sum.a, scoreB: sum.b };
  }
  const legs = { a: 0, b: 0 }, restSum = { a: 0, b: 0 };
  let legNo = 0, rest = { a: 501, b: 501 }, who = l.starter;
  for (const v of l.visits) {
    if (legs.a === target || legs.b === target) fail('Aufnahme nach Spielende');
    let r = rest[who], out = false;
    for (const [n, m] of v) {
      r -= n * m;
      if (r < 0 || r === 1 || (r === 0 && m !== 2)) { r = rest[who]; break; } // Bust: Aufnahme zählt nicht
      if (r === 0) { out = true; break; }
    }
    rest[who] = r;
    if (out) {
      legs[who]++; restSum[other(who)] += rest[other(who)];
      legNo++; rest = { a: 501, b: 501 };
      who = legNo % 2 ? other(l.starter) : l.starter;
    } else who = other(who);
  }
  if (legs.a !== target && legs.b !== target) fail('Spiel nachgerechnet nicht fertig');
  return { legsA: legs.a, legsB: legs.b, restA: restSum.a, restB: restSum.b };
}

// Finalbäume: jede Paarung folgt aus Setzliste bzw. Siegern/Verlierern der Vorgängerspiele
function checkPairings(st) {
  const fl = L.resolveFinals(st), by = Object.fromEntries(fl.map((m) => [m.id, m]));
  const F = st.finals;
  for (const m of fl) {
    let ea, eb;
    if (m.roundIdx === -1) { const q = F.rs.playIn.find((x) => x.id === m.id); ea = q.a; eb = q.b; }
    else if (m.third) {
      const semis = fl.filter((o) => o.tree === m.tree && !o.third && o.roundIdx === m.roundIdx - 1);
      ea = semis[0].loser ?? null; eb = semis[1].loser ?? null;
    } else if (m.roundIdx === 0) {
      const def = m.tree === 'cf' ? F.champ : F.rs;
      const seat = (seed) => {
        const q = m.tree === 'rs' && F.rs.playIn.find((x) => x.seed === seed);
        return q ? by[q.id].winner ?? null : def.seeds[seed - 1] ?? null;
      };
      ea = seat(m.seedA); eb = seat(m.seedB);
      if (m.seedA + m.seedB !== def.size + 1) fail(`${m.id}: Platz ${m.seedA} gegen ${m.seedB}`);
    } else {
      const [fa, fb] = m.from.map((id) => by[id]);
      ea = fa.winner ?? null; eb = fb.winner ?? null;
    }
    if ((m.a ?? null) !== ea || (m.b ?? null) !== eb) fail(`${m.id}: Paarung ${m.a}–${m.b}, erwartet ${ea}–${eb}`);
    // Ergebnis gehört zur Paarung, Sieger passt zum Ergebnis
    const r = F.results[m.id];
    if (m.winner && !m.walkover) {
      if (!r || r.a !== m.a || r.b !== m.b) fail(`${m.id}: Sieger ohne passendes Ergebnis`);
      const aw = m.kind === 'shootout' ? r.scoreA > r.scoreB : r.legsA > r.legsB;
      if (m.winner !== (aw ? m.a : m.b) || m.loser !== (aw ? m.b : m.a)) fail(`${m.id}: Sieger passt nicht zum Ergebnis`);
    }
    if (m.walkover && m.a && m.b) fail(`${m.id}: Freilos mit zwei Spielern`);
    if (m.walkover && m.winner && m.winner !== (m.a || m.b)) fail(`${m.id}: Freilos-Sieger falsch`);
    if (!m.walkover && !m.waiting && (!m.a || !m.b)) fail(`${m.id}: spielbar ohne zwei Spieler`);
    if (m.tree === 'cf' && m.target !== (m.short === 'F' ? 3 : 2)) fail(`${m.id}: Best of falsch (${m.target})`);
    if (m.tree === 'rs' && m.kind !== 'shootout') fail(`${m.id}: Rising Stars ohne Shootout`);
  }
}

// Wilder Wurf: bei kleinem Rest gern genau auf 0 mit Single/Triple, auf Rest 1 oder drüber
function wildVisit(rest, rng) {
  const darts = [];
  for (let i = 0; i < 3; i++) {
    const r = S.evalX01Visit(darts, rest).restAfter;
    let d;
    const x = rng();
    if (r <= 60 && x < 0.3 && r % 3 === 0 && r <= 60 && r / 3 <= 20) d = [r / 3, 3];
    else if (r <= 20 && x < 0.5) d = [r, 1];
    else if (r <= 21 && r >= 2 && x < 0.7) d = [r - 1, 1];
    else if (x < 0.8) d = [25, 1 + Math.floor(rng() * 2)];
    else d = rng() < 0.1 ? [0, 0] : [1 + Math.floor(rng() * 20), 1 + Math.floor(rng() * 3)];
    darts.push(d);
    const v = S.evalX01Visit(darts, rest);
    if (v.finish || v.bust) break;
  }
  return darts;
}

// Ein aufgerufenes Spiel komplett über die Tablet-Eingaben spielen (wie das echte Tablet)
function playLive(st, id, rng) {
  const info = L.matchInfo(st, id);
  const l = st.live[id];
  const op = (o) => L.liveOp(st, id, { seq: l.seq, ...o }, rng);
  if (!l.starter) { if (!l.ok.a) op({ op: 'ok', who: 'a' }); if (!l.ok.b) op({ op: 'ok', who: 'b' }); op({ op: 'draw' }); }
  for (let g = 0; g < 3000; g++) {
    const r = S.replay(l, info);
    if (r.done) {
      op({ op: 'endok', who: 'a' }); const out = op({ op: 'endok', who: 'b' }).result;
      if (!out) fail('kein Ergebnis nach beiden Bestätigungen');
      const mine = myReplay(l, info.kind, info.target);
      for (const k of Object.keys(mine)) if (mine[k] !== out[k]) fail(`Tablet rechnet ${k}=${out[k]}, nachgerechnet ${mine[k]} (${id})`);
      if (out.legRests) {
        if (out.legRests.reduce((s, x) => s + x[0], 0) !== out.restA || out.legRests.reduce((s, x) => s + x[1], 0) !== out.restB) fail('Reste pro Leg ≠ Summe');
      }
      stats.nachgerechnet++;
      return out;
    }
    const darts = info.kind === 'shootout' ? Demo.shootVisit(rng) : rng() < 0.3 ? wildVisit(r.rest[r.toThrow], rng) : Demo.botVisit(r.rest[r.toThrow], rng);
    op({ op: 'visit', darts });
    if (rng() < 0.02) { op({ op: 'undo' }); op({ op: 'visit', darts }); }
    L.finaleLive(st); L.visitEvent(st, id);
  }
  fail('Spiel endet nicht ' + id);
}

function oneTournament(seed) {
  const rng = mkRng(seed);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  let st = L.defaultState();
  // Feldgröße: meist realistisch (30–48), manchmal Randfälle
  const N = rng() < 0.7 ? 30 + Math.floor(rng() * 19) : pick([4, 5, 6, 7, 8, 9, 15, 16, 17, 18, 19, 20, 31, 32, 33, 34, 39, 40, 41, 49, 55, 63, 64]);
  const subs = N % 2 && rng() < 0.5 ? 1 : 0;
  const s = st.settings;
  s.boards = rng() < 0.6 ? 6 : pick([1, 2, 3, 4, 5, 8]);
  s.groupRounds = rng() < 0.8 ? 3 : pick([1, 2, 4, 5]);
  s.championsSize = rng() < 0.85 ? 0 : pick([8, 16, 32]);
  s.risingSize = rng() < 0.9 ? 16 : 8;
  const tieMode = rng() < 0.35;
  const liveShare = rng() < 0.2 ? 0.3 : 0.05;
  const chaos = rng() < 0.5;
  ctx = `seed ${seed}: N=${N}+${subs} Boards=${s.boards} Runden=${s.groupRounds} CS=${s.championsSize} RS=${s.risingSize}${tieMode ? ' gleichstand' : ''}${chaos ? ' chaos' : ''}`;
  for (let i = 0; i < N + subs; i++) st.players.push({ id: `p${st.seq++}`, name: i < N ? `Spieler ${i + 1}` : `Ersatz ${i}`, checkedIn: true, startNr: null, sub: i >= N });
  // ein paar nicht eingecheckte, die nicht mitspielen dürfen
  const ghosts = Math.floor(rng() * 3);
  for (let i = 0; i < ghosts; i++) st.players.push({ id: `p${st.seq++}`, name: `Fehlt ${i}`, checkedIn: false, startNr: null, sub: false });
  if (N + subs < 4) return;
  L.drawAndCreateGroup(st, rng);
  checkGroupDraw(st, s.groupRounds);
  if (st.players.some((p) => !p.checkedIn && p.startNr)) fail('nicht eingecheckt, aber Startnummer');
  const opts = { manualSchiri: false };
  let tieChecked = false, guard = 0;
  while (st.phase !== 'done') {
    if (++guard > 5000) fail('Turnier hängt in Phase ' + st.phase);
    L.autoAssign(st);
    // Neustart: Zustand wie aus state.json laden
    if (rng() < 0.01) { st = JSON.parse(JSON.stringify(st)); stats.neustart++; }
    const { fl, called } = checkCalls(st, opts);
    L.publicView(st, { admin: true }); L.tickerText(st); L.finaleLive(st);
    if (st.phase !== 'setup') checkStandings(st);
    if (st.finals) checkPairings(st);

    if (st.phase === 'group' && st.group.every((m) => m.status === 'done')) {
      const tab = checkStandings(st);
      const exp = expectTie(st);
      const t = L.cutTie(st);
      if (!!exp !== !!t) fail(`Stechen erwartet ${!!exp}, erkannt ${!!t}`);
      if (t) {
        if (!tieChecked) { stats.stechen++; tieChecked = true; }
        if (JSON.stringify(t.ids.slice().sort()) !== JSON.stringify(exp.ids.slice().sort())) fail('Stechen: falsche Spieler');
        if (!t.resolved) {
          let err = ''; try { L.createFinals(st); } catch (e) { err = e.message; }
          if (!/Stechen/.test(err)) fail('Finals trotz offenem Stechen');
          // Stechen werfen; manchmal absichtlich gleiche Summen → nochmal
          const sc = Object.fromEntries(t.next.map((id) => [id, rng() < 0.5 ? 60 : Math.floor(rng() * 181)]));
          const before = t.next.length;
          L.addTiebreakRound(st, sc); stats.stechenRunden++;
          const t2 = L.cutTie(st);
          if (!t2.resolved) { stats.stechenNochmal++; if (t2.next.length > before) fail('Stechen: mehr Spieler im nächsten Durchgang'); }
          // Chaos: nach dem Stechen wird ein Vorrundenergebnis korrigiert → anderes Feld an der Grenze
          if (chaos && rng() < 0.2) {
            const g = pick(st.group.filter((m) => !m.result.bye));
            L.applyResult(st, g.id, legsResult(rng, 2, false), 'admin'); stats.korrekturG++;
            const t3 = L.cutTie(st);
            if (t3 && t3.key !== t2.key) { stats.keyWechsel++; if (t3.rounds.length) fail('altes Stechen gilt für neue Gruppe'); }
          }
          continue;
        }
        // entschieden: Reihenfolge an der Grenze folgt dem Stechen
        const order = L.standings(st).filter((r) => !r.sub).map((r) => r.id);
        const sl = order.slice(t.from - 1, t.to);
        if (JSON.stringify(sl) !== JSON.stringify(t.order)) fail('Tabelle folgt nicht dem Stechen');
      }
      if (chaos && rng() < 0.1) { // Vorrunden-Ergebnis kurz vor den Finals noch korrigiert
        const g = pick(st.group.filter((m) => !m.result.bye));
        L.clearResult(st, g.id); stats.korrekturG++; continue;
      }
      L.createFinals(st);
      checkFinalsCreated(st, L.standings(st));
      tieChecked = false;
      continue;
    }

    if (!called.length) fail(`nichts aufgerufen in Phase ${st.phase} (${st.group.filter((m) => m.status !== 'done').length} Vorrunde offen)`);
    const id = pick(called);
    const info = L.matchInfo(st, id, fl);

    // Störungen
    const x = rng();
    if (chaos && x < 0.03) { L.uncallMatch(st, id); stats.aufrufZurueck++; continue; }
    if (chaos && x < 0.05) { L.resetLive(st, id); continue; }
    if (chaos && x < 0.06) { // Turnierleitung setzt den Schiri von Hand (darf auch jemand sein, der gerade spielt? nein: nur Prüfung, dass kein Absturz)
      const cand = pick(st.players.filter((p) => p.startNr && p.id !== info.a && p.id !== info.b));
      L.setSchiri(st, id, rng() < 0.5 ? { name: 'Orga' } : { playerId: cand.id }); opts.manualSchiri = true; continue;
    }
    if (chaos && st.phase === 'finals' && x < 0.09) {
      // Korrektur eines fertigen Finalspiels: Ergebnis umdrehen → spätere Paarungen ändern sich, falsche Aufrufe fallen weg
      const done = fl.filter((m) => m.result && !m.walkover);
      if (done.length) {
        const m = pick(done);
        const r = m.result;
        const flip = m.kind === 'shootout' ? { scoreA: r.scoreB, scoreB: r.scoreA } : { legsA: r.legsB, legsB: r.legsA, restA: r.restB, restB: r.restA };
        L.applyResult(st, m.id, flip, 'admin'); stats.korrekturF++; st._korrF = true;
        const dropped = L.dropStaleCalls(st);
        for (const did of dropped) if (st.live[did]) fail('Live-Stand nach Zurücknahme noch da');
        continue;
      }
    }
    if (chaos && st.phase === 'group' && x < 0.08) {
      const done = st.group.filter((m) => m.status === 'done' && !m.result.bye);
      if (done.length) { const g = pick(done); L.applyResult(st, g.id, legsResult(rng, 2, tieMode), 'admin'); stats.korrekturG++; continue; }
    }

    let res;
    const y = rng();
    if (y < liveShare) { res = playLive(st, id, rng); stats.live++; }
    else if (y < liveShare + 0.03) {
      const body = info.kind === 'shootout' ? shootResult(rng, tieMode) : legsResult(rng, info.target, tieMode);
      res = L.liveOp(st, id, { seq: st.live[id].seq, op: 'manual', ...body }).result; stats.notfall++;
    } else res = info.kind === 'shootout' ? shootResult(rng, tieMode) : legsResult(rng, info.target, tieMode);
    L.applyResult(st, id, res, 'test');
    stats.spiele++;
  }
  checkBracketEnd(st);
  stats.turniere++;
}

// Ungültige Eingaben werden abgewiesen
function invalidInputs() {
  ctx = 'Eingabeprüfung';
  const bad = (fn, re) => { let e = ''; try { fn(); } catch (x) { e = x.message; } if (!re.test(e)) fail('nicht abgewiesen: ' + fn.toString()); };
  bad(() => L.validateResult('legs', 2, { legsA: 2, legsB: 2 }), /genau 2 Legs/);
  bad(() => L.validateResult('legs', 2, { legsA: 1, legsB: 0 }), /genau 2 Legs/);
  bad(() => L.validateResult('legs', 3, { legsA: 2, legsB: 1 }), /genau 3 Legs/);
  bad(() => L.validateResult('legs', 2, { legsA: 2, legsB: 0, restA: 40, restB: 10 }), /Restpunkte müssen 0/);
  bad(() => L.validateResult('legs', 2, { legsA: 2, legsB: 1, restA: -1, restB: 10 }), /Restpunkte ungültig/);
  bad(() => L.validateResult('legs', 2, { legsA: 2, legsB: 1, restA: 1100, restB: 10 }), /Restpunkte ungültig/);
  bad(() => L.validateResult('shootout', null, { scoreA: 100, scoreB: 100 }), /Gleichstand/);
  bad(() => L.validateResult('shootout', null, { scoreA: 1000, scoreB: 100 }), /zwischen 0 und 900/);
  // legRests, die nicht zum Ergebnis passen, werden verworfen
  const r = L.validateResult('legs', 2, { legsA: 2, legsB: 1, restA: 50, restB: 70, legRests: [[0, 30], [50, 0], [0, 99]] });
  if (r.legRests) fail('unpassende legRests übernommen');
  const st = L.defaultState();
  for (let i = 1; i <= 3; i++) st.players.push({ id: 'p' + i, name: 'S' + i, checkedIn: true });
  bad(() => L.drawAndCreateGroup(st), /Mindestens 4/);
  st.players.push({ id: 'p4', name: 'S4', checkedIn: true });
  L.drawAndCreateGroup(st, mkRng(5));
  bad(() => L.createFinals(st), /offen/);
  const g = st.group.find((m) => m.b !== L.BYE);
  bad(() => L.addTiebreakRound(st, {}), /kein Stechen/);
  L.autoAssign(st);
  const id = st.group.find((m) => m.status === 'called').id;
  const l = st.live[id];
  bad(() => L.liveOp(st, id, { seq: l.seq + 5, op: 'ok', who: 'a' }), /geändert/);
  bad(() => L.liveOp(st, id, { seq: l.seq, op: 'draw' }), /beide Spieler/);
  bad(() => L.liveOp(st, id, { seq: l.seq, op: 'endok', who: 'a' }), /nicht zu Ende/);
  bad(() => L.liveOp(st, id, { seq: l.seq, op: 'visit', darts: [[20, 3]] }), /./);
  bad(() => L.setSchiri(st, id, { playerId: l.a }), /eigenes Spiel/);
  void g;
}

invalidInputs();
const t0 = Date.now();
for (let i = 0; i < COUNT; i++) oneTournament(SEED0 + i);
console.log(`stress: ${stats.turniere} Turniere, ${stats.spiele} Spiele (${stats.live} live, davon ${stats.nachgerechnet} Pfeil für Pfeil nachgerechnet, ${stats.notfall} Notfall) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`  Stechen ${stats.stechen} (Durchgänge ${stats.stechenRunden}, davon erneut ${stats.stechenNochmal}, neue Grenze nach Korrektur ${stats.keyWechsel}) · Korrekturen Vorrunde ${stats.korrekturG}, Finals ${stats.korrekturF} · Aufrufe zurück ${stats.aufrufZurueck} · Neustarts ${stats.neustart}`);
console.log(`  Freilose Vorrunde ${stats.freilosG}, Finals ${stats.freilosF} · Vorqualifikation ${stats.vq} · ohne Rising Stars ${stats.ohneFinale} · Rest ohne Platz ${stats.extra}`);
