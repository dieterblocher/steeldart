'use strict';
// Unit-Tests für src/scoring.js (ohne Abhängigkeiten, node:assert)
const assert = require('node:assert/strict');
const S = require('../src/scoring');

let n = 0;
const test = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FEHLER: ${name}\n`, e); process.exit(1); } };
const T = (x) => [x, 3], D = (x) => [x, 2], Sg = (x) => [x, 1];
const MISS = [0, 0], BULL = [25, 2], SBULL = [25, 1];
const BO3 = { kind: 'legs', target: 2 };
const BO5 = { kind: 'legs', target: 3 };

// Leg in 501: 9-Darter-Variante T20×3, T20×3, T20 T19 D12
const nine = [[T(20), T(20), T(20)], [T(20), T(20), T(20)], [T(20), T(19), D(12)]];
const filler = [Sg(1), Sg(1), Sg(1)]; // 3 Punkte, damit der Gegner zwischendurch wirft

test('Pfeile gültig/ungültig', () => {
  assert.ok(S.validDart(T(20)) && S.validDart(BULL) && S.validDart(SBULL) && S.validDart(MISS));
  assert.ok(!S.validDart([25, 3]) && !S.validDart([21, 1]) && !S.validDart([0, 1]) && !S.validDart([5, 0]) && !S.validDart('x'));
});

test('ohne Los kein Stand', () => {
  const st = S.replay({ visits: [] }, BO3);
  assert.equal(st.toThrow, null);
  assert.throws(() => S.checkVisit({ visits: [] }, BO3, [T(20)]), /auslosen/);
});

test('Wechsel der Spieler und Rest', () => {
  const st = S.replay({ starter: 'b', visits: [[T(20), T(20), T(20)], [Sg(20), Sg(5), Sg(1)]] }, BO3);
  assert.equal(st.rest.b, 321); assert.equal(st.rest.a, 475); assert.equal(st.toThrow, 'b');
  assert.deepEqual(st.lastVisit.b.darts, [T(20), T(20), T(20)]);
});

test('Bust: unter 0, Rest 1, 0 ohne Double', () => {
  assert.deepEqual(S.evalX01Visit([T(20)], 40), { score: 0, bust: true, finish: false, restAfter: 40 });
  assert.equal(S.evalX01Visit([Sg(19)], 20).bust, true);           // Rest 1
  assert.equal(S.evalX01Visit([Sg(20)], 20).bust, true);           // 0 mit Single
  assert.equal(S.evalX01Visit([T(10), Sg(2)], 32).bust, true);     // 32-30=2, dann S2 → 0 ohne Double
  assert.equal(S.evalX01Visit([T(10), D(1)], 32).finish, true);
});

test('Bust mitten in der Aufnahme beendet sie', () => {
  assert.throws(() => S.evalX01Visit([T(20), Sg(1)], 40), /Überwerfen/);
  const st = S.replay({ starter: 'a', visits: [[T(20), T(20), T(20)], filler, [T(20), T(20), T(20)], filler, [T(20), T(20)]] }, BO3);
  // a: 501-180-180 = 141, dann T20 T20 = 120 → Rest 21, kein Bust
  assert.equal(st.rest.a, 21);
  const st2 = S.replay({ starter: 'a', visits: [[T(20), T(20), T(20)], filler, [T(20), T(20), T(20)], filler, [T(20), T(20), T(20)]] }, BO3);
  // 141 - 180 → Bust, Rest bleibt 141
  assert.equal(st2.rest.a, 141); assert.equal(st2.lastVisit.a.bust, true); assert.equal(st2.toThrow, 'b');
});

test('Finish nur mit Double, Bull zählt als Double', () => {
  assert.equal(S.evalX01Visit([BULL], 50).finish, true);
  assert.equal(S.evalX01Visit([SBULL, SBULL], 50).bust, true);
  assert.equal(S.evalX01Visit([Sg(10), D(20)], 50).finish, true);
  assert.throws(() => S.evalX01Visit([D(20), Sg(1)], 40), /Finish/);
});

test('Leg gewonnen, Anwurf wechselt, Restpunkte des Verlierers', () => {
  const v = [nine[0], filler, nine[1], filler, nine[2]]; // a gewinnt Leg 1, b hat 501-6 = 495 Rest
  const st = S.replay({ starter: 'a', visits: v }, BO3);
  assert.equal(st.legsA, 1); assert.equal(st.legsB, 0);
  assert.equal(st.legs[0].winner, 'a');
  assert.equal(st.toThrow, 'b');           // Leg 2 beginnt b
  assert.equal(st.rest.a, 501); assert.equal(st.rest.b, 501);
  assert.equal(st.restB, 495); assert.equal(st.restA, 0);
});

test('Match 2:1, Los-Gewinner beginnt Entscheidungsleg, Restpunkte stimmen', () => {
  const visits = [
    // Leg 1, a beginnt, a gewinnt; b hat 495 Rest
    nine[0], filler, nine[1], filler, nine[2],
    // Leg 2, b beginnt, b gewinnt; a hat 501 - 3 - 3 = 495 Rest
    nine[0], filler, nine[1], filler, nine[2],
    // Leg 3, a beginnt wieder, a gewinnt; b hat 495 Rest
    nine[0], filler, nine[1], filler, nine[2],
  ];
  const st = S.replay({ starter: 'a', visits }, BO3);
  assert.equal(st.legs[1].starter, 'b'); assert.equal(st.legs[2].starter, 'a');
  assert.ok(st.done); assert.equal(st.winner, 'a');
  assert.deepEqual(S.result(st), { legsA: 2, legsB: 1, restA: 495, restB: 990, legRests: [[0, 495], [495, 0], [0, 495]] });
  // Scoredifferenz-Regel aus CLAUDE.md: geworfen A − geworfen B = RestB − RestA
  const thrownA = 501 * 2 + 6, thrownB = 501 + 12;
  assert.equal(thrownA - thrownB, 990 - 495);
});

test('nach Spielende keine Aufnahme mehr', () => {
  const visits = [nine[0], filler, nine[1], filler, nine[2], filler, nine[0], filler, nine[1], filler, nine[2]];
  // Leg 2 beginnt b mit filler → a wirft danach
  const st = S.replay({ starter: 'a', visits }, BO3);
  assert.ok(st.done); assert.equal(st.winner, 'a'); assert.deepEqual(S.result(st), { legsA: 2, legsB: 0, restA: 0, restB: 495 + 492, legRests: [[0, 495], [0, 492]] });
  assert.throws(() => S.checkVisit({ starter: 'a', visits }, BO3, [MISS]), /beendet/);
});

test('Finale Best of 5 braucht 3 Legs', () => {
  const leg = [nine[0], filler, nine[1], filler, nine[2]];
  const legB = [filler, nine[0], filler, nine[1], filler, nine[2]]; // a beginnt, b gewinnt
  // Leg 1 a beginnt (a gewinnt), Leg 2 b beginnt (b gewinnt), Leg 3 a beginnt (a gewinnt), Leg 4 b beginnt (b gewinnt), Leg 5 a beginnt
  const visits = [...leg, ...leg, ...leg, ...leg];
  const st = S.replay({ starter: 'a', visits }, BO5);
  assert.equal(st.legsA, 2); assert.equal(st.legsB, 2); assert.ok(!st.done); assert.equal(st.toThrow, 'a');
  const fin = S.replay({ starter: 'a', visits: [...visits, ...legB] }, BO5);
  assert.ok(fin.done); assert.equal(fin.winner, 'b');
});

test('Rückgängig = letzte Aufnahme weg, auch über Leg-Grenze', () => {
  const visits = [nine[0], filler, nine[1], filler, nine[2]];
  const st = S.replay({ starter: 'a', visits: visits.slice(0, -1) }, BO3);
  assert.equal(st.legsA, 0); assert.equal(st.rest.a, 141); assert.equal(st.toThrow, 'a');
});

test('Average', () => {
  const st = S.replay({ starter: 'a', visits: [nine[0], filler, nine[1], filler, nine[2]] }, BO3);
  assert.equal(st.avgA, 167);  // 501 in 9 Pfeilen
  assert.equal(st.avgB, 3);
  // Finish mit weniger Pfeilen zählt nur die geworfenen
  const st2 = S.replay({ starter: 'a', visits: [nine[0], filler, nine[1], filler, [T(20), T(19)], filler, [D(12)]] }, BO3);
  assert.equal(st2.avgA, Math.round((501 / 10) * 300) / 100);
});

test('weniger als 3 Pfeile ohne Finish erlaubt (Rest = Miss)', () => {
  const st = S.replay({ starter: 'a', visits: [[T(20)], filler] }, BO3);
  assert.equal(st.rest.a, 441); assert.equal(st.toThrow, 'a');
  assert.throws(() => S.replay({ starter: 'a', visits: [[]] }, BO3), /1 bis 3/);
  assert.throws(() => S.replay({ starter: 'a', visits: [[T(20), T(20), T(20), T(20)]] }, BO3), /1 bis 3/);
});

test('Shootout: 5 Aufnahmen, höhere Summe gewinnt', () => {
  const SO = { kind: 'shootout' };
  const a = [T(20), Sg(5), Sg(1)], b = [Sg(20), Sg(20), Sg(20)]; // 66 vs 60
  const visits = []; for (let i = 0; i < 5; i++) visits.push(a, b);
  const st = S.replay({ starter: 'a', visits }, SO);
  assert.ok(st.done); assert.equal(st.winner, 'a'); assert.deepEqual(S.result(st), { scoreA: 330, scoreB: 300 });
  const half = S.replay({ starter: 'a', visits: visits.slice(0, 9) }, SO);
  assert.ok(!half.done); assert.equal(half.toThrow, 'b');
});

test('Shootout: Gleichstand → Stechen mit je 3 Pfeilen', () => {
  const SO = { kind: 'shootout' };
  const x = [Sg(20), Sg(20), Sg(20)];
  const visits = []; for (let i = 0; i < 5; i++) visits.push(x, x);
  const st = S.replay({ starter: 'b', visits }, SO);
  assert.ok(!st.done); assert.ok(st.extra); assert.equal(st.toThrow, 'b');
  const st2 = S.replay({ starter: 'b', visits: [...visits, [BULL, MISS, MISS], [T(20), MISS, MISS]] }, SO);
  assert.ok(st2.done); assert.equal(st2.winner, 'a'); assert.deepEqual(S.result(st2), { scoreA: 360, scoreB: 350 });
  // Stechen wieder gleich → weiter
  const st3 = S.replay({ starter: 'b', visits: [...visits, x, x] }, SO);
  assert.ok(!st3.done);
});

test('Finish-Vorschläge', () => {
  assert.equal(S.checkout(170), 'T20 T20 Bull');
  assert.equal(S.checkout(40), 'D20');
  assert.equal(S.checkout(50), 'Bull');
  assert.equal(S.checkout(100), 'T20 D20');
  assert.equal(S.checkout(3), 'S1 D1');
  assert.equal(S.checkout(60), 'S20 D20');
  assert.equal(S.checkout(110), 'T20 Bull');
  assert.equal(S.checkout(167), 'T20 T19 Bull');
  for (const r of [169, 168, 166, 165, 163, 162, 159, 1, 171]) assert.equal(S.checkout(r), null, `Rest ${r}`);
  assert.equal(S.checkout(170, 2), null);  // nur noch 2 Pfeile
  // jeder Vorschlag muss rechnerisch aufgehen und mit Double enden
  for (let r = 2; r <= 170; r++) {
    const c = S.checkout(r); if (!c) continue;
    const parse = (t) => (t === 'Bull' ? [25, 2] : t === '25' ? [25, 1] : [Number(t.slice(1)), { S: 1, D: 2, T: 3 }[t[0]]]);
    const darts = c.split(' ').map(parse);
    assert.equal(darts.reduce((s, d) => s + S.dartScore(d), 0), r, `Summe ${r}`);
    assert.ok(S.isDouble(darts[darts.length - 1]), `Double ${r}`);
  }
});

test('Reste pro Leg werden mit dem Ergebnis gespeichert (logic.validateResult)', () => {
  const Lg = require('../src/logic');
  const r = Lg.validateResult('legs', 2, { legsA: 2, legsB: 1, restA: 12, restB: 43, legRests: [[0, 23], [12, 0], [0, 20]] });
  assert.deepEqual(r.legRests, [[0, 23], [12, 0], [0, 20]]);
  // passt nicht zum Ergebnis → weggelassen, Ergebnis bleibt gültig
  assert.equal(Lg.validateResult('legs', 2, { legsA: 2, legsB: 1, restA: 12, restB: 44, legRests: [[0, 23], [12, 0], [0, 20]] }).legRests, undefined);
  assert.equal(Lg.validateResult('legs', 2, { legsA: 2, legsB: 0, restA: 0, restB: 40 }).legRests, undefined);
});

test('freies Spiel: 301, ein Leg', () => {
  const st = S.replay({ starter: 'b', visits: [[T(20), T(20), T(20)], filler, [T(20), T(15), D(8)]] }, { kind: 'legs', target: 1, start: 301 });
  assert.ok(st.done); assert.equal(st.winner, 'b'); assert.equal(st.legs[0].rest.a, 298);
});

test('Single Out: Finish mit jedem Pfeil, Rest 1 erlaubt', () => {
  assert.equal(S.evalX01Visit([Sg(19)], 20, 'single').restAfter, 1);
  assert.equal(S.evalX01Visit([Sg(19)], 20, 'single').bust, false);
  assert.equal(S.evalX01Visit([Sg(20)], 20, 'single').finish, true);
  assert.equal(S.evalX01Visit([T(20)], 40, 'single').bust, true);
  const st = S.replay({ starter: 'a', visits: [[T(20), T(20), T(20)], filler, [T(20), T(20), T(20)], filler, [T(20), T(20), T(7)]] }, { kind: 'legs', target: 1, out: 'single' });
  assert.ok(st.done); assert.equal(st.winner, 'a');
  assert.equal(S.checkout(180, 3, 'single'), 'T20 T20 T20');
  assert.equal(S.checkout(1, 3, 'single'), 'S1');
});

test('Triple Out: nur mit Triple, Rest 1 und 2 überworfen', () => {
  assert.equal(S.evalX01Visit([T(20)], 60, 'triple').finish, true);
  assert.equal(S.evalX01Visit([D(20)], 40, 'triple').bust, true);
  assert.equal(S.evalX01Visit([Sg(18)], 20, 'triple').bust, true);   // Rest 2
  assert.equal(S.evalX01Visit([Sg(19)], 20, 'triple').bust, true);   // Rest 1
  assert.equal(S.evalX01Visit([Sg(17)], 20, 'triple').restAfter, 3);
  assert.equal(S.checkout(3, 3, 'triple'), 'T1');
  assert.equal(S.checkout(180, 3, 'triple'), 'T20 T20 T20');
  assert.equal(S.checkout(2, 3, 'triple'), null);
  for (const out of ['single', 'triple']) for (let r = 1; r <= 180; r++) {
    const c = S.checkout(r, 3, out); if (!c) continue;
    const parse = (t) => (t === 'Bull' ? [25, 2] : t === '25' ? [25, 1] : [Number(t.slice(1)), { S: 1, D: 2, T: 3 }[t[0]]]);
    const darts = c.split(' ').map(parse);
    assert.equal(darts.reduce((q, d) => q + S.dartScore(d), 0), r, `${out} Summe ${r}`);
    assert.ok(S.evalX01Visit(darts, r, out).finish, `${out} Finish ${r}: ${c}`);
  }
});

test('Turnier bleibt Double Out (ohne out-Angabe)', () => {
  assert.equal(S.evalX01Visit([Sg(20)], 20).bust, true);
  assert.equal(S.checkout(170), 'T20 T20 Bull');
});

console.log(`scoring: ${n} Tests ok`);
