'use strict';
// Testmodus (nur mit DEMO=1): spielt aufgerufene Spiele mit einem Wurf-Bot über die Tablet-Logik
// (liveOp) durch – so entstehen vollständige Ergebnisse mit Resten pro Leg, Anwurf und Average.
// Wird auch von test/sim.js benutzt.
const L = require('./logic');
const S = require('./scoring');

// Laien-Bot: wirft eine Aufnahme bei Rest `rest`, stoppt bei Finish oder Bust
function botVisit(rest, rng) {
  const darts = []; let r = rest;
  for (let i = 0; i < 3; i++) {
    let d;
    if (r <= 40 && r % 2 === 0) d = rng() < 0.35 ? [r / 2, 2] : [[r / 2, 1], [0, 0]][Math.floor(rng() * 2)];
    else if (r === 50) d = rng() < 0.3 ? [25, 2] : [25, 1];
    else if (r > 60) d = [[20, 3], [20, 1], [5, 1], [1, 1], [19, 3], [0, 0]][Math.floor(rng() * 6)];
    else d = [Math.max(1, Math.min(20, r - 32)), 1];
    darts.push(d);
    const v = S.evalX01Visit(darts, rest);
    if (v.finish || v.bust) break;
    r = v.restAfter;
  }
  return darts;
}
const shootVisit = (rng) => [0, 1, 2].map(() => (rng() < 0.1 ? [0, 0] : [1 + Math.floor(rng() * 20), 1 + Math.floor(rng() * 3)]));

// Spielt ein aufgerufenes Spiel zu Ende (auch eines, das am Tablet schon begonnen wurde)
function playMatch(st, id, rng = Math.random) {
  const info = L.matchInfo(st, id);
  const l = st.live[id];
  const op = (o) => L.liveOp(st, id, { seq: l.seq, ...o }, rng);
  if (!l.starter) {
    if (!l.ok.a) op({ op: 'ok', who: 'a' });
    if (!l.ok.b) op({ op: 'ok', who: 'b' });
    op({ op: 'draw' });
  }
  for (let g = 0; g < 2000; g++) {
    const r = S.replay(l, info);
    if (r.done) { op({ op: 'endok', who: 'a' }); return op({ op: 'endok', who: 'b' }).result; }
    op({ op: 'visit', darts: info.kind === 'shootout' ? shootVisit(rng) : botVisit(r.rest[r.toThrow], rng) });
  }
  throw new Error('Spiel endet nicht: ' + id);
}

// Stechen an der Grenze auswürfeln (3 Pfeile je Spieler), bis es entschieden ist
function resolveTie(st, rng = Math.random) {
  for (let i = 0; i < 50; i++) {
    const t = L.cutTie(st);
    if (!t || t.resolved) return;
    L.addTiebreakRound(st, Object.fromEntries(t.next.map((id) => [id, shootVisit(rng).reduce((s, d) => s + S.dartScore(d), 0)])));
  }
}

// Legt ein frisches Demo-Turnier an: N Spieler (erfundene Namen), eingecheckt, ausgelost,
// erste Spiele aufgerufen, Schiris dort „Orga-Team“. `st` muss frisch sein (defaultState).
const VORNAMEN = 'Anna Ben Clara David Eva Felix Greta Hannes Ida Jonas Klara Lukas Mia Noah Olga Paul Rosa Simon Tina Uwe Vera Willi Xaver Yvonne Zoe Bernd Doris Egon Frieda Gustl Heiner Inge Jürgen Karin Lothar Moni Norbert Otto Petra Rudi Sepp Traudl Ulli Walter Hilde Fritz Gerda Hubert Lena Max Nina Oskar Pia Quirin Rita Stefan Theo Ute Vroni Wolfgang Xenia Yusuf Zita Albert'.split(' ');
const NACHNAMEN = 'Maier Schmid Bühler Haug Kohler Fischer Weber Wagner Beck Lang Graf Hahn Roth Vogt Keller Frank Berger Wolf Seitz Kuhn'.split(' ');
function setup(st, opts = {}, rng = Math.random) {
  const n = Math.max(4, Math.min(64, Number(opts.players) | 0 || 48));
  const subs = Math.max(0, Math.min(2, Number(opts.subs) | 0));
  for (let i = 0; i < n + subs; i++) {
    const name = i < n ? `${VORNAMEN[i % VORNAMEN.length]} ${NACHNAMEN[Math.floor(rng() * NACHNAMEN.length)]}${i >= VORNAMEN.length ? ' ' + (Math.floor(i / VORNAMEN.length) + 1) : ''}` : `Orga Ersatz ${i - n + 1}`;
    st.players.push({ id: `p${st.seq++}`, name, checkedIn: true, startNr: null, sub: i >= n });
  }
  L.drawAndCreateGroup(st, rng);
  L.logResult(st, 'Die Vorrunde ist ausgelost – viel Erfolg!');
  L.autoAssign(st);
  for (const l of Object.values(st.live || {})) if (!l.schiri) l.schiri = { name: 'Orga-Team' };
  return { players: n, subs, matches: st.group.length };
}

// mode: 'one' | 'ten' | 'count' (Anzahl `count`) | 'group' (bis Vorrunde fertig) | 'all' (bis Turnierende, erzeugt die Finalrunden)
function play(st, mode, rng = Math.random, count) {
  const limit = mode === 'count' ? Math.max(1, Number(count) | 0) : mode === 'one' ? 1 : mode === 'ten' ? 10 : Infinity;
  const autoCall = st.settings.autoCall;
  st.settings.autoCall = true; // auch bei manuellem Aufruf weiterspielen
  let played = 0;
  try {
    for (let guard = 0; guard < 5000 && played < limit; guard++) {
      L.autoAssign(st);
      if (st.phase === 'group' && st.group.every((m) => m.status === 'done')) {
        if (mode !== 'all') break;
        resolveTie(st, rng);
        L.createFinals(st); L.logResult(st, 'Die Finalrunden stehen fest!');
        continue;
      }
      if (st.phase !== 'group' && st.phase !== 'finals') break;
      if (mode === 'group' && st.phase !== 'group') break;
      const fl = L.resolveFinals(st);
      const called = [
        ...st.group.filter((m) => m.status === 'called').map((m) => m.id),
        ...fl.filter((m) => m.call && !m.winner).map((m) => m.id),
      ].filter((id) => st.live[id]);
      if (!called.length) break;
      const id = called[Math.floor(rng() * called.length)];
      L.applyResult(st, id, playMatch(st, id, rng), 'demo');
      played++;
    }
  } finally {
    st.settings.autoCall = autoCall;
  }
  return played;
}

module.exports = { botVisit, shootVisit, playMatch, play, resolveTie, setup };
