'use strict';
// Scoring am Board-Tablet: 501 Double-Out und Shootout.
// Gespeichert werden nur Los (starter) und bestätigte Aufnahmen (visits); alles andere rechnet replay().
// Läuft im Server (require) und im Browser (window.Scoring), damit beide dieselben Regeln anwenden.

(function (root) {
  const START = 501;
  const SHOOTOUT_VISITS = 5;

  // Pfeil = [Zahl, Faktor]: Zahl 1–20 oder 25, Faktor 1/2/3 (Bull nur 1/2); [0, 0] = Miss
  function validDart(d) {
    if (!Array.isArray(d) || d.length !== 2) return false;
    const [n, f] = d;
    if (n === 0) return f === 0;
    if (Number.isInteger(n) && n >= 1 && n <= 20) return f === 1 || f === 2 || f === 3;
    if (n === 25) return f === 1 || f === 2;
    return false;
  }
  const dartScore = ([n, f]) => n * f;
  const isDouble = ([n, f]) => f === 2 && n > 0;
  const dartLabel = ([n, f]) => (n === 0 ? 'Miss' : n === 25 ? (f === 2 ? 'Bull' : '25') : `${['', 'S', 'D', 'T'][f]}${n}`);

  const other = (p) => (p === 'a' ? 'b' : 'a');

  // Out-Modi: Turnier immer Double Out; im freien Spiel auch Single/Triple Out.
  // fin = mit welchem Pfeil darf man auf 0 gehen, min = kleinster Rest, der noch zu beenden ist
  const OUT = {
    double: { fin: isDouble, min: 2, label: 'Double Out' },
    single: { fin: ([n]) => n > 0, min: 1, label: 'Single Out' },
    triple: { fin: ([, f]) => f === 3, min: 3, label: 'Triple Out' },
  };
  const outRule = (out) => OUT[out] || OUT.double;

  // Wertet eine Aufnahme bei Rest `rest` aus. Pfeile nach Finish oder Bust sind ein Fehler.
  function evalX01Visit(darts, rest, out = 'double') {
    const rule = outRule(out);
    let r = rest;
    for (let i = 0; i < darts.length; i++) {
      const after = r - dartScore(darts[i]);
      const last = i === darts.length - 1;
      if (after < 0 || (after > 0 && after < rule.min) || (after === 0 && !rule.fin(darts[i]))) {
        if (!last) throw new Error('Nach dem Überwerfen sind keine weiteren Pfeile möglich.');
        return { score: 0, bust: true, finish: false, restAfter: rest };
      }
      if (after === 0) {
        if (!last) throw new Error('Nach dem Finish sind keine weiteren Pfeile möglich.');
        return { score: rest, bust: false, finish: true, restAfter: 0 };
      }
      r = after;
    }
    return { score: rest - r, bust: false, finish: false, restAfter: r };
  }

  function checkDarts(darts) {
    if (!Array.isArray(darts) || darts.length < 1 || darts.length > 3) throw new Error('Eine Aufnahme hat 1 bis 3 Pfeile.');
    if (!darts.every(validDart)) throw new Error('Ungültiger Pfeil.');
  }

  // Rechnet den kompletten Spielstand aus Los und Aufnahmen.
  // opts: { kind: 'legs' | 'shootout', target: Legs zum Sieg (2 bzw. 3 im Finale),
  //         start: 501 (freies Spiel auch 301/701), out: 'double' (freies Spiel auch 'single'/'triple') }
  function replay(live, opts) {
    const visits = (live && live.visits) || [];
    const starter = live && live.starter;
    if (opts.kind === 'shootout') return replayShootout(visits, starter);
    const target = opts.target || 2;
    const start = opts.start || START;   // freies Spiel: auch 301/701
    const st = {
      kind: 'legs', target, starter: starter || null,
      legs: [], legsA: 0, legsB: 0, restA: 0, restB: 0,
      pts: { a: 0, b: 0 }, darts: { a: 0, b: 0 },
      done: false, winner: null, toThrow: null, rest: { a: start, b: start },
    };
    if (!starter) return finishStats(st);
    let leg = null;
    const newLeg = () => {
      const s = st.legs.length % 2 === 0 ? starter : other(starter);
      leg = { starter: s, visits: [], rest: { a: start, b: start }, winner: null };
      st.legs.push(leg);
    };
    newLeg();
    let p = leg.starter;
    for (const darts of visits) {
      if (st.done) throw new Error('Das Spiel ist schon beendet.');
      checkDarts(darts);
      const v = evalX01Visit(darts, leg.rest[p], opts.out);
      leg.rest[p] = v.restAfter;
      leg.visits.push({ p, darts, ...v });
      st.pts[p] += v.score;
      st.darts[p] += v.finish ? darts.length : 3;
      if (v.finish) {
        leg.winner = p;
        if (p === 'a') { st.legsA++; st.restB += leg.rest.b; } else { st.legsB++; st.restA += leg.rest.a; }
        if (st.legsA === target || st.legsB === target) { st.done = true; st.winner = p; continue; }
        newLeg(); p = leg.starter;
      } else p = other(p);
    }
    if (!st.done) { st.toThrow = p; st.rest = { ...leg.rest }; }
    else st.rest = { ...leg.rest };
    return finishStats(st);
  }

  function finishStats(st) {
    const avg = (q) => (st.darts[q] ? Math.round((st.pts[q] / st.darts[q]) * 300) / 100 : 0);
    st.avgA = avg('a'); st.avgB = avg('b');
    const last = st.legs.length ? st.legs[st.legs.length - 1] : null;
    st.leg = st.legs.length;
    st.lastVisit = { a: null, b: null };
    st.legVisits = { a: 0, b: 0 }; // Aufnahmen im laufenden (bzw. letzten) Leg
    if (last) for (const v of last.visits) { st.lastVisit[v.p] = v; st.legVisits[v.p]++; }
    return st;
  }

  // Shootout: abwechselnd je 5 Aufnahmen à 3 Pfeile, höhere Summe gewinnt.
  // Gleichstand nach gleich vielen Aufnahmen (≥ 5): je eine weitere Aufnahme (Stechen).
  function replayShootout(visits, starter) {
    const st = {
      kind: 'shootout', starter: starter || null, visits: [], sum: { a: 0, b: 0 }, count: { a: 0, b: 0 },
      scoreA: 0, scoreB: 0, done: false, winner: null, toThrow: null, extra: false,
    };
    if (!starter) return st;
    let p = starter;
    for (const darts of visits) {
      if (st.done) throw new Error('Das Shootout ist schon beendet.');
      checkDarts(darts);
      const score = darts.reduce((s, d) => s + dartScore(d), 0);
      st.visits.push({ p, darts, score });
      st.sum[p] += score; st.count[p]++;
      if (st.count.a === st.count.b && st.count.a >= SHOOTOUT_VISITS) {
        if (st.sum.a !== st.sum.b) { st.done = true; st.winner = st.sum.a > st.sum.b ? 'a' : 'b'; }
        else st.extra = true;
      }
      p = other(p);
    }
    st.scoreA = st.sum.a; st.scoreB = st.sum.b;
    if (!st.done) st.toThrow = p;
    return st;
  }

  // Prüft eine neue Aufnahme gegen den aktuellen Stand (wirft Error mit deutscher Meldung).
  function checkVisit(live, opts, darts) {
    if (!live || !live.starter) throw new Error('Erst auslosen, wer beginnt.');
    replay({ ...live, visits: [...(live.visits || []), darts] }, opts);
  }

  // Ergebnis für applyResult in logic.js
  function result(st) {
    if (!st.done) return null;
    if (st.kind === 'shootout') return { scoreA: st.scoreA, scoreB: st.scoreB };
    // legRests: Rest beider Spieler am Ende jedes Legs (Sieger 0), z. B. [[0, 23], [12, 0], [0, 20]]
    return { legsA: st.legsA, legsB: st.legsB, restA: st.restA, restB: st.restB, legRests: st.legs.map((l) => [l.rest.a, l.rest.b]) };
  }

  // ---------- Finish-Vorschläge ----------
  // Erst wenige Pfeile, dann der bevorzugte letzte Pfeil, dann bevorzugte Vorbereitung.
  // Unmögliche Reste (bei Double Out z. B. 159, 162 …) → null. Tabellen je Out-Modus, erst bei Bedarf gebaut.
  const SETUP = [];
  for (let n = 20; n >= 1; n--) SETUP.push([n, 3]);
  for (let n = 20; n >= 1; n--) SETUP.push([n, 1]);
  SETUP.push([25, 1], [25, 2]);
  const FINISHERS = {
    double: [20, 16, 18, 12, 10, 8, 19, 17, 14, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2, 1].map((n) => [n, 2]).concat([[25, 2]]),
    single: [...SETUP.filter(([, f]) => f === 3), [25, 2], ...[20, 16, 18, 12, 10, 8, 19, 17, 14, 15, 13, 11, 9, 7, 6, 5, 4, 3, 2, 1].map((n) => [n, 2]), ...SETUP.filter(([n, f]) => f === 1)],
    triple: SETUP.filter(([, f]) => f === 3),
  };
  const CHECKOUT = {};
  function table(out) {
    if (CHECKOUT[out]) return CHECKOUT[out];
    const fins = FINISHERS[out], t = {};
    const hit = new Map(); for (const d of SETUP) if (!hit.has(dartScore(d))) hit.set(dartScore(d), d);
    for (let r = 1; r <= 180; r++) {
      let best = null;
      const one = fins.find((d) => dartScore(d) === r);
      if (one) best = [one];
      if (!best) for (const d of fins) { const s = hit.get(r - dartScore(d)); if (s) { best = [s, d]; break; } }
      if (!best) {
        outer: for (const d of fins) for (const s1 of SETUP) {
          const s2 = hit.get(r - dartScore(d) - dartScore(s1));
          if (s2) { best = [s1, s2, d]; break outer; }
        }
      }
      if (best) t[r] = best;
    }
    return (CHECKOUT[out] = t);
  }
  // Vorschlag für Rest `rest` mit `left` verbleibenden Pfeilen in der Aufnahme
  function checkout(rest, left = 3, out = 'double') {
    const c = table(OUT[out] ? out : 'double')[rest];
    return c && c.length <= left ? c.map(dartLabel).join(' ') : null;
  }

  const Scoring = { START, SHOOTOUT_VISITS, OUT, validDart, dartScore, dartLabel, isDouble, evalX01Visit, replay, checkVisit, result, checkout };
  if (typeof module !== 'undefined' && module.exports) module.exports = Scoring;
  else root.Scoring = Scoring;
})(typeof window !== 'undefined' ? window : this);
