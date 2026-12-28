'use strict';
window.T = (() => {
  // Kein ?? / ?. in Browser-Code: ältere iPads (Safari < 13.4) brechen sonst mit Syntaxfehler ab
  const nz = (v, d) => (v === null || v === undefined ? d : v);
  const esc = (v) => String(nz(v, '')).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Logo nicht geladen (z. B. Server gerade neu gestartet)? Alle 10 s neu versuchen – Beamer laufen stundenlang ohne Neuladen
  const isLogo = (img) => img && img.tagName === 'IMG' && /^\/logo(\?|$)/.test(img.getAttribute('src') || '');
  const retryLogo = (img) => setTimeout(() => { img.src = '/logo?v=' + Date.now(); }, 10000);
  document.addEventListener('error', (e) => { if (isLogo(e.target)) retryLogo(e.target); }, true);
  // Fehler vor dem Laden dieses Skripts verpasst der Handler → beim Start einmal nachsehen
  const checkLogos = () => document.querySelectorAll('img').forEach((img) => { if (isLogo(img) && img.complete && !img.naturalWidth) retryLogo(img); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', checkLogos); else checkLogos();

  async function api(url, body) {
    const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const r = await fetch(url, opt);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `Fehler ${r.status}`); e.status = r.status; throw e; }
    return j;
  }

  // Laufende Aufnahmen je Board (aus dem Ereignis „pfeil“); gelöscht beim OK („wurf“) bzw. veraltet, sobald der Stand eine weitere Aufnahme zeigt
  const pendingByBoard = {};
  const pendingFor = (b, m) => {
    const p = pendingByBoard[b];
    if (!p || !m || p.matchId !== m.id || Date.now() - p.at > 60000) return null;
    const n = m.live && m.live.lastVisit ? m.live.lastVisit.n : 0;
    return p.n === n ? p : null; // inzwischen bestätigt → veraltet
  };

  // ---------- Eine Live-Verbindung für alle Tabs eines Browsers ----------
  // Ohne HTTPS erlauben Browser nur 6 Verbindungen pro Server, und jede EventSource belegt eine dauerhaft.
  // Mit vielen offenen Tabs (Admin, Beamer, Live, Tablets …) warten sonst alle anderen Anfragen.
  // Deshalb hält nur ein Tab („Leiter“) die Verbindung und reicht die Ereignisse per BroadcastChannel weiter;
  // wer Leiter ist, regelt ein Eintrag mit Herzschlag im localStorage. Ohne beides: jeder Tab eigene Verbindung.
  const hub = (() => {
    const handlers = new Set();
    const emit = (name, data) => handlers.forEach((h) => h(name, data));
    const EVENTS = ['update', 'ping', 'wurf', 'pfeil', 'version', 'durchsage', 'sounds', 'logo'];
    const KEY = 'steeldart-live-leiter', me = Math.random().toString(36).slice(2);
    let es = null, leader = false, ch = null;
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return undefined; } };
    const write = (v) => { try { if (v) localStorage.setItem(KEY, JSON.stringify(v)); else localStorage.removeItem(KEY); } catch { /* egal */ } };
    const open = () => {
      if (es) return;
      es = new EventSource('/api/events');
      EVENTS.forEach((name) => es.addEventListener(name, (e) => { emit(name, e.data); if (ch && leader) ch.postMessage({ name, data: e.data }); }));
      es.onerror = () => { if (es) es.close(); es = null; setTimeout(() => { if (leader || !ch) open(); }, 3000); };
    };
    const close = () => { if (es) { es.close(); es = null; } };
    // Erst verbinden, wenn eine Seite Live-Daten will (T.live) – z. B. /training braucht keine
    let started = false;
    const hubApi = { on: (h) => { handlers.add(h); if (!started) { started = true; start(); } }, reconnect: () => { close(); if (leader || !ch) open(); } };
    return hubApi;
    function start() {
    if (!('BroadcastChannel' in window) || read() === undefined) { open(); return; }
    ch = new BroadcastChannel('steeldart-live');
    ch.onmessage = (m) => { if (!leader && m.data && m.data.name) emit(m.data.name, m.data.data); };
    const tick = () => {
      const cur = read(), now = Date.now();
      if (leader) {
        if (cur && cur.id !== me && cur.ts > now - 5000) { leader = false; close(); return; } // ein anderer Tab hat übernommen
        write({ id: me, ts: now });
      } else if (!cur || cur.ts < now - 5000) {   // kein lebender Leiter → übernehmen (kurz warten, falls zwei gleichzeitig wollen)
        write({ id: me, ts: now });
        setTimeout(() => { const c = read(); if (c && c.id === me && !leader) { leader = true; open(); } }, 150 + Math.random() * 250);
      }
    };
    tick(); setInterval(tick, 2000);
    window.addEventListener('pagehide', () => { if (leader) { write(null); close(); } });
    }
  })();

  // ---------- Neue Version → Seite neu laden ----------
  // Der Server schickt eine Versionskennung (Ereignis „version“, Herzschlag, Feld „build“). Ändert sie sich,
  // lädt sich die Seite nach kurzer, zufälliger Pause neu – aber erst, wenn T.canReload() es erlaubt
  // (Seiten setzen das, z. B. nicht mitten in einer Eingabe).
  let myBuild = null, reloadPending = false;
  const canReload = () => {
    const a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox') return false;
    if (document.querySelector('dialog[open]')) return false;
    return !window.T || !T.canReload || T.canReload();
  };
  function checkBuild(b) {
    if (!b || b === '1') return;
    if (myBuild === null) { myBuild = b; return; }
    if (b === myBuild || reloadPending) return;
    reloadPending = true;
    const tryReload = () => (canReload() ? location.reload() : setTimeout(tryReload, 2000));
    setTimeout(tryReload, 1000 + Math.random() * 3000);
  }

  // Lädt Daten bei jeder Änderung neu (Live-Ereignisse über den Hub, mit Fallback-Polling)
  function live(url, onData, onErr) {
    let busy = false, again = false, lastRev = 0;
    const load = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try { const d = await api(url); lastRev = d.rev; checkBuild(d.build); onData(d); } catch (e) { onErr && onErr(e); }
      busy = false;
      if (again) { again = false; load(); }
    };
    load();
    // Wachhund: kommt 30 s lang nichts (z. B. weil ein Proxy puffert), neu verbinden und bis dahin alle 5 s selbst nachfragen
    let lastMsg = Date.now(), polling = null;
    const alive = () => { lastMsg = Date.now(); if (polling) { clearInterval(polling); polling = null; } };
    hub.on((name, data) => {
      alive();
      try {
        if (name === 'version' || name === 'ping') checkBuild(data);
        else if (name === 'update') { if (Number(data) !== lastRev) load(); }
        else if (name === 'wurf') {
          const d = JSON.parse(data);
          // Bestätigte Aufnahme: Scheibe sofort leeren, neuen Rest aber schon zeigen, bis der neue Spielstand da ist (sonst springt die Zahl kurz zurück)
          pendingByBoard[d.board] = { board: d.board, matchId: d.matchId, n: d.nBefore, who: d.who, confirmed: true, rest: d.rest, total: d.total, darts: [], at: Date.now() };
          window.dispatchEvent(new CustomEvent('wurf', { detail: d }));
        } else if (name === 'sounds') {
          window.dispatchEvent(new CustomEvent('sounds')); // Sounds hochgeladen/gelöscht → Liste neu laden (ton.js)
        } else if (name === 'logo') {
          // Logo im Admin geändert → alle Logo-Bilder neu laden
          document.querySelectorAll('img[src^="/logo"]').forEach((img) => { img.src = '/logo?v=' + data; });
        } else if (name === 'durchsage') {
          window.dispatchEvent(new CustomEvent('durchsage', { detail: JSON.parse(data) }));
        } else if (name === 'pfeil') {
          // Einzelne Pfeile der laufenden Aufnahme (noch ohne OK) – nur zur Anzeige
          const d = JSON.parse(data);
          if (d.darts.length) pendingByBoard[d.board] = d; else delete pendingByBoard[d.board];
          window.dispatchEvent(new CustomEvent('pfeil', { detail: d }));
        }
      } catch { /* kaputte Nachricht ignorieren */ }
    });
    setInterval(() => {
      if (Date.now() - lastMsg < 30000) return;
      if (!polling) { polling = setInterval(load, 5000); load(); }
      hub.reconnect(); lastMsg = Date.now() - 15000; // nächster Versuch in 15 s, falls wieder nichts kommt
    }, 10000);
    setInterval(load, 60000);
    return load;
  }

  function toast(msg, err) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.setAttribute('role', 'status');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), err ? 5000 : 2500);
  }

  const name = (p) => (p ? p.name : '—');

  function score(m) {
    const r = m.result;
    if (!r) return ['', ''];
    if (m.kind === 'shootout') return [r.scoreA, r.scoreB];
    return [r.legsA, r.legsB];
  }

  // Reste pro Leg, z. B. „L1 0:23 · L2 12:0 · L3 0:20“
  function legsText(r) {
    return r && Array.isArray(r.legRests) ? r.legRests.map((x, i) => `L${i + 1} ${x[0]}:${x[1]}`).join(' · ') : '';
  }

  function matchHTML(m, o = {}) {
    const [sa, sb] = score(m);
    const done = !!(m.result || m.winner);
    const aw = done && (m.winner ? m.winner === (m.a && m.a.id) : m.result.legsA > m.result.legsB);
    const cls = (isA) => (!done ? '' : (isA === aw ? 'w' : 'l'));
    const seedA = o.seeds && m.seedA ? `<span class="seed">${m.seedA}</span>` : '';
    const seedB = o.seeds && m.seedB ? `<span class="seed">${m.seedB}</span>` : '';
    let meta = '';
    if (o.meta !== false) {
      const left = o.label || (m.short ? esc(m.short) : `R${m.round} · Sp. ${m.num}`);
      let right = '';
      if (m.walkover && m.winner) right = 'Freilos';
      else if (m.board && !done) right = `<span class="pill blue">Board ${m.board}</span>`;
      else if (m.reported && !done) right = '<span class="pill warn">gemeldet</span>';
      else if (m.result && m.result.bye) right = 'Freilos';
      else if (m.kind === 'shootout') right = 'Shootout';
      else if (m.target === 3) right = 'Best of 5';
      meta = `<div class="meta"><span>${left}</span><span>${right}</span></div>`;
    }
    const pa = m.a ? esc(m.a.name) : (m.waiting ? '<span class="dim">offen</span>' : '<span class="dim">Freilos</span>');
    const pb = m.b ? esc(m.b.name) : (m.waiting ? '<span class="dim">offen</span>' : '<span class="dim">Freilos</span>');
    return `<div class="match${m.board && !done ? ' live' : ''}">${meta}
      <div class="p ${cls(true)}">${seedA}${pa}</div><div class="s ${cls(true)}">${esc(sa)}</div>
      <div class="p ${cls(false)}">${seedB}${pb}</div><div class="s ${cls(false)}">${esc(sb)}</div>
      ${o.legs !== false && legsText(m.result) ? `<div class="legd">${legsText(m.result)}</div>` : ''}</div>`;
  }

  function standingsHTML(rows, champSize, o = {}) {
    const cut = champSize || 32;
    const head = `<tr><th class="n">#</th><th>Name</th><th class="n">Sp</th><th class="n">Siege</th><th class="n">Legs</th><th class="n">±Leg</th><th class="n hide-sm">±Score</th></tr>`;
    const body = rows.slice(o.from || 0, o.to || rows.length).map((r) => `<tr class="${r.rank === cut ? 'cut' : ''}" data-pid="${esc(r.id)}">
      <td class="n">${nz(r.rank, '–')}</td><td>${esc(r.name)}${r.sub ? ' <span class="pill">Ersatz</span>' : ''}${r.tie ? ' <span class="pill warn">Stechen</span>' : ''}</td>
      <td class="n">${r.played}</td><td class="n">${r.wins}</td><td class="n">${r.legsFor}:${r.legsAgainst}</td>
      <td class="n">${r.legDiff > 0 ? '+' : ''}${r.legDiff}</td><td class="n hide-sm">${r.scoreDiff > 0 ? '+' : ''}${r.scoreDiff}</td></tr>`).join('');
    return `<table>${head}${body}</table>`;
  }

  // ---------- Begegnungen eines Spielers (Hover bzw. Tippen auf eine Tabellenzeile) ----------
  function playerMatchesHTML(group, row) {
    const ms = group.filter((m) => (m.a && m.a.id === row.id) || (m.b && m.b.id === row.id)).sort((x, y) => x.round - y.round);
    const lines = ms.map((m) => {
      const isA = m.a && m.a.id === row.id, opp = isA ? m.b : m.a, r = m.result;
      let res, cls = '';
      if (r && r.bye) { res = 'Freilos'; cls = 'w'; }
      else if (r) {
        const my = isA ? r.legsA : r.legsB, their = isA ? r.legsB : r.legsA;
        cls = my > their ? 'w' : 'l';
        const legs = Array.isArray(r.legRests) ? r.legRests.map((x, i) => `L${i + 1} ${isA ? x[0] : x[1]}:${isA ? x[1] : x[0]}`).join(' · ') : '';
        res = `<b>${my}:${their}</b> ${my > their ? '✓' : '✗'}${legs ? `<span class="pl">${legs}</span>` : ''}`;
      } else res = m.status === 'called' ? `<span class="pill blue">läuft · Board ${m.board}</span>` : '<span class="dim">offen</span>';
      return `<tr class="${cls}"><td class="dim">R${m.round}</td><td>${opp ? esc(opp.name) : 'Freilos'}</td><td class="n">${res}</td></tr>`;
    }).join('');
    const sign = (v) => (v > 0 ? '+' : '') + v;
    return `<div class="ph">${row.rank ? row.rank + '. ' : ''}${esc(row.name)} <span class="dim">· Startnr. ${row.startNr}</span></div>
      <table>${lines || '<tr><td class="dim">Noch keine Spiele.</td></tr>'}</table>
      <div class="ps">Siege ${row.wins} · Legs ${row.legsFor}:${row.legsAgainst} (${sign(row.legDiff)}) · Score ${sign(row.scoreDiff)}</div>`;
  }

  // Bindet das Begegnungen-Fenster an einen Tabellen-Container. getData liefert {group, standings}.
  function bindStandings(el, getData) {
    let pop = document.getElementById('pmPop');
    if (!pop) { pop = document.createElement('div'); pop.id = 'pmPop'; pop.className = 'pmpop hide'; pop.setAttribute('role', 'dialog'); document.body.appendChild(pop); }
    let pinned = null;
    const show = (tr) => {
      const d = getData(), row = d && d.standings.find((r) => r.id === tr.dataset.pid);
      if (!row) return;
      pop.innerHTML = playerMatchesHTML(d.group, row);
      pop.classList.remove('hide');
      const rc = tr.getBoundingClientRect(), pw = Math.min(420, window.innerWidth - 16);
      pop.style.width = pw + 'px';
      pop.style.left = Math.max(8, Math.min(rc.left + 40, window.innerWidth - pw - 8)) + 'px';
      const below = rc.bottom + 6, h = pop.offsetHeight;
      pop.style.top = (below + h < window.innerHeight ? below : Math.max(8, rc.top - h - 6)) + 'px';
    };
    const hide = () => { pop.classList.add('hide'); pinned = null; };
    el.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse' || pinned) return; const tr = e.target.closest('tr[data-pid]'); if (tr) show(tr); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !pinned) hide(); });
    el.addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-pid]'); if (!tr) return;
      if (pinned === tr.dataset.pid) return hide();
      pinned = tr.dataset.pid; show(tr);
    });
    document.addEventListener('click', (e) => { if (pinned && !el.contains(e.target) && !pop.contains(e.target)) hide(); });
    window.addEventListener('scroll', () => { if (!pinned) pop.classList.add('hide'); }, { passive: true });
  }

  // ---------- Dartscheibe (SVG) mit Treffern der letzten Aufnahme ----------
  // Maße nach Turnierscheibe (mm): Bull 6,35, Bull-Ring 15,9, Triple 99–107, Doppel 162–170.
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, ring: 15.9, t0: 99, t1: 107, d0: 162, d1: 170 };
  const pt = (r, deg) => { const a = (deg * Math.PI) / 180; return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`; };
  const sector = (r0, r1, a0, a1) => `M${pt(r1, a0)}A${r1} ${r1} 0 0 1 ${pt(r1, a1)}L${pt(r0, a1)}A${r0} ${r0} 0 0 0 ${pt(r0, a0)}Z`;
  const segAngle = (n) => -90 + ORDER.indexOf(n) * 18;
  let boardBase = null;
  function boardBaseSVG() {
    if (boardBase) return boardBase;
    let g = '<circle r="200" fill="#16171a"/>';
    ORDER.forEach((n, i) => {
      const c = -90 + i * 18, a0 = c - 9, a1 = c + 9, even = i % 2 === 0;
      const single = even ? '#2b2d31' : '#a9aca7', ring = even ? '#d8261d' : '#1e4fc6';
      g += `<path d="${sector(R.ring, R.t0, a0, a1)}" fill="${single}"/><path d="${sector(R.t0, R.t1, a0, a1)}" fill="${ring}"/>`
        + `<path d="${sector(R.t1, R.d0, a0, a1)}" fill="${single}"/><path d="${sector(R.d0, R.d1, a0, a1)}" fill="${ring}"/>`
        + `<text x="${(186 * Math.cos((c * Math.PI) / 180)).toFixed(1)}" y="${(186 * Math.sin((c * Math.PI) / 180)).toFixed(1)}" fill="#d4d5d1" font-size="22" font-weight="700" text-anchor="middle" dominant-baseline="central" font-family="Varta,sans-serif">${n}</text>`;
    });
    g += `<circle r="${R.ring}" fill="#1e4fc6"/><circle r="${R.bull}" fill="#d8261d"/>`;
    return (boardBase = g);
  }
  // hits: [[Zahl, Faktor], …]; leuchtet je Pfeil das getroffene Feld (Single: inneres und äußeres Feld)
  function dartboardSVG(hits = [], cls = '') {
    let h = '';
    (hits || []).forEach(([n, f], i) => {
      if (!n) return;
      const nd = i === hits.length - 1 && cls.includes('pend') ? ' nd' : ''; // neuester Pfeil blitzt auf
      if (n === 25) { h += f === 2 ? `<circle r="${R.bull}" class="hit${nd}"/>` : `<path d="M${R.ring} 0A${R.ring} ${R.ring} 0 1 0 ${-R.ring} 0A${R.ring} ${R.ring} 0 1 0 ${R.ring} 0ZM${R.bull} 0A${R.bull} ${R.bull} 0 1 1 ${-R.bull} 0A${R.bull} ${R.bull} 0 1 1 ${R.bull} 0Z" fill-rule="evenodd" class="hit${nd}"/>`; return; }
      const c = segAngle(n), a0 = c - 9, a1 = c + 9;
      // Triple/Doppel etwas breiter als der echte Ring, damit man sie auf dem Beamer erkennt
      if (f === 3) h += `<path d="${sector(R.t0 - 6, R.t1 + 6, a0, a1)}" class="hit${nd}"/>`;
      else if (f === 2) h += `<path d="${sector(R.d0 - 8, R.d1 + 4, a0, a1)}" class="hit${nd}"/>`;
      else h += `<path d="${sector(R.ring, R.t0, a0, a1)}" class="hit s${nd}"/><path d="${sector(R.t1, R.d0, a0, a1)}" class="hit s${nd}"/>`;
    });
    return `<svg class="dboard ${cls}" viewBox="-205 -205 410 410" aria-hidden="true">${boardBaseSVG()}${h}</svg>`;
  }
  const dartLabel = ([n, f]) => (n === 0 ? 'Miss' : n === 25 ? (f === 2 ? 'Bull' : '25') : `${['', 'S', 'D', 'T'][f]}${n}`);

  // ---------- Board-Kachel mit Live-Stand (Zuschauerseite, Beamer) ----------
  // Auf der Scheibe stehen nur die Pfeile, die gerade getippt werden; mit OK ist sie sofort wieder frei.
  // m = laufendes Spiel (aus /api/state) oder null
  // Name zweizeilig: Vorname oben, Rest darunter
  const name2 = (n) => { const s = String(n).trim(), i = s.indexOf(' '); return i < 0 ? `<span>${esc(s)}</span>` : `<span>${esc(s.slice(0, i))}</span><span>${esc(s.slice(i + 1))}</span>`; };

  function boardTile(b, m, label, o = {}) {
    if (!m) return `<div class="tile free" data-b="${b}"><div class="th"><b>Board ${b}</b><span class="pill">frei</span></div>
      <div class="tb"><div class="tp"><div class="tfree">${o.freeText || 'frei'}</div></div><div class="tbd">${dartboardSVG([], 'dim')}</div></div></div>`;
    const L = m.live, A = m.a, B = m.b;
    let rows, meta = '', last = '';
    if (!L) {
      rows = `<div class="tr"><span class="rs"></span><span class="nm">${name2(A.name)}</span></div><div class="tr"><span class="rs"></span><span class="nm">${name2(B.name)}</span></div>`;
    } else {
      const shoot = m.kind === 'shootout';
      // laufende Aufnahme (Pfeile ohne OK) vorrechnen, damit der Rest live mitzählt
      const pd = pendingFor(b, m);
      let pv = null;
      if (pd && pd.confirmed) pv = shoot ? { total: pd.total } : { restAfter: pd.rest };
      else if (pd) {
        const sum = pd.darts.reduce((q, d) => q + d[0] * d[1], 0), rest = pd.who === 'a' ? L.restA : L.restB;
        pv = shoot ? { score: sum } : (() => { try { return window.Scoring ? window.Scoring.evalX01Visit(pd.darts, rest) : { score: sum, restAfter: rest - sum }; } catch { return { score: sum, restAfter: rest - sum }; } })();
      }
      const val = (who) => {
        const base = shoot ? (who === 'a' ? L.scoreA : L.scoreB) : (who === 'a' ? L.restA : L.restB);
        if (!pv || pd.who !== who) return base;
        if (pd.confirmed) return shoot ? nz(pv.total, base) : nz(pv.restAfter, base);
        return shoot ? base + pv.score : pv.bust ? base : pv.restAfter;
      };
      // Spiel-Average (3 Pfeile) klein rechts neben dem Namen
      // dazu die letzte Aufnahme des Spielers (Issue #9): „zuletzt 60“ bzw. „zuletzt Bust“
      const avg = (who) => {
        const v = who === 'a' ? L.avgA : L.avgB, lv = L.last ? L.last[who] : null, ld = L.lastDarts ? L.lastDarts[who] : null;
        // einzelne Pfeile nur am Infoscreen sichtbar (.lvd), auf dem Handy ist die Spalte zu schmal
        const darts = ld && ld.length ? `<span class="lvd">: ${esc(ld.map(dartLabel).join(' - '))}</span>` : '';
        const last = lv == null ? '' : `<span class="lv${lv === 'Bust' ? ' bust' : lv >= 100 ? ' hi' : ''}">zuletzt <b>${esc(lv)}</b>${darts}</span>`;
        // Aufnahmen im laufenden Leg (Shootout: insgesamt)
        const nv = L.visits ? L.visits[who] : 0, cnt = nv ? `<span class="lva"> · ${nv} Aufn.</span>` : '';
        return `<span class="av">Ø ${v == null ? '–' : v.toFixed(1).replace('.', ',')}${cnt}${last}</span>`;
      };
      // Spielende: Sieger aus dem Legstand bzw. den Shootout-Summen
      const winner = L.done ? (shoot ? (L.scoreA > L.scoreB ? 'a' : 'b') : (L.legsA > L.legsB ? 'a' : 'b')) : null;
      const row = (p, who) => `<div class="tr ${L.toThrow === who ? 'act' : ''} ${winner === who ? 'win' : ''}"><span class="rs">${nz(val(who), '')}</span><span class="nm">${name2(p.name)}</span>${avg(who)}</div>`;
      rows = row(A, 'a') + row(B, 'b');
      if (!L.starter) meta = L.ok.a && L.ok.b ? 'Wird ausgelost …' : 'Begrüßung am Board';
      else if (L.done) meta = `<span class="wn">${esc((winner === 'a' ? A : B).name)} gewinnt ${(() => { const [x, y] = shoot ? [L.scoreA, L.scoreB] : [L.legsA, L.legsB]; return winner === 'a' ? `${x} : ${y}` : `${y} : ${x}`; })()}</span>`;
      else if (shoot) meta = `Shootout · Aufnahme ${Math.max(L.countA, L.countB)}${L.extra ? ' · Stechen' : '/5'}`;
      else meta = `Legs ${L.legsA} : ${L.legsB}${m.target === 3 ? ' · Best of 5' : ''}`;
      if (pd && !pd.confirmed) {
        const res = pv.bust ? 'Bust' : pv.finish ? 'Check!' : pv.score;
        // noch fehlende Pfeile als Striche (außer die Aufnahme ist durch Bust/Finish schon zu Ende)
        const labels = pd.darts.map(dartLabel);
        if (!pv.bust && !pv.finish) while (labels.length < 3) labels.push('–');
        last = `<div class="tl live">${labels.join(' · ')} = <b>${res}</b></div>`;
      }
      // Finish-Weg für den Spieler am Wurf (Turnier: Double Out), mit den noch übrigen Pfeilen der laufenden Aufnahme
      if (!shoot && L.starter && !L.done && L.toThrow && window.Scoring) {
        const live = pd && !pd.confirmed && pd.who === L.toThrow;
        if (!(live && (pv.bust || pv.finish))) {
          const rest = live ? pv.restAfter : (L.toThrow === 'a' ? L.restA : L.restB);
          const co = window.Scoring.checkout(rest, live ? 3 - pd.darts.length : 3);
          if (co) last += `<div class="tco">Finish: ${esc(co)}</div>`;
        }
      }
    }
    const sch = L && L.schiri ? `<div class="ts">Schiri: ${esc(L.schiri)}</div>` : '';
    return `<div class="tile busy" data-b="${b}"><div class="th"><b>Board ${b}</b><span class="pill blue">${esc(label)}</span></div>
      <div class="tb"><div class="tp">${rows}${meta ? `<div class="tm">${meta}</div>` : ''}${last}${sch}</div>
      <div class="tbd">${(() => { const pd = L && pendingFor(b, m); return dartboardSVG(pd ? pd.darts : [], pd && !pd.confirmed ? 'pend' : ''); })()}</div></div></div>`;
  }

  // ---------- Einblendungen bei Aufnahmen (Live-Seite, Beamer) ----------
  // Kleine Karten am Rand; 180 und High Finish (ab 100) groß in der Mitte.
  function throwFx(opts = {}) {
    const root = opts.root || document.body;
    const box = document.createElement('div'); box.className = 'fxbox'; root.appendChild(box);
    const bigQ = []; let bigOn = false;
    const enabled = opts.enabled || (() => true);
    function big(html, cls) {
      bigQ.push([html, cls]);
      if (bigOn) return;
      const nextBig = () => {
        const it = bigQ.shift(); if (!it) { bigOn = false; return; }
        bigOn = true;
        const el = document.createElement('div'); el.className = 'fxbig ' + it[1]; el.innerHTML = it[0];
        root.appendChild(el);
        setTimeout(() => { el.classList.add('out'); setTimeout(() => { el.remove(); nextBig(); }, 500); }, it[1] === 's180' ? 5000 : 4000);
      };
      nextBig();
    }
    window.addEventListener('wurf', (e) => {
      const v = e.detail; if (!enabled() || !v) return;
      const nm = esc(v.name), d = v.darts.map(esc).join(' · ');
      let cls = '', sc = String(v.score), extra = '';
      if (v.kind === 'shootout') extra = `<span class="x">gesamt ${v.total}</span>`;
      else if (v.bust) { cls = 'bust'; sc = 'Bust'; }
      else if (v.finish) { cls = 'fin'; sc = `Check ${v.checkout}`; extra = `<span class="x">${v.done ? `gewinnt ${v.legsMe}:${v.legsOpp}!` : `Legs ${v.legsMe}:${v.legsOpp}`}</span>`; }
      else { if (v.score === 180) cls = 's180'; else if (v.score >= 100) cls = 'hi'; extra = `<span class="x">Rest ${v.rest}</span>`; }
      const card = document.createElement('div'); card.className = 'fxc ' + cls;
      card.innerHTML = `<span class="b">B${v.board}</span><span class="nm">${nm}</span><span class="d">${d}</span><span class="sc">${sc}</span>${extra}`;
      box.prepend(card);
      while (box.children.length > (opts.max || 4)) box.lastChild.remove();
      setTimeout(() => { card.classList.add('out'); setTimeout(() => card.remove(), 400); }, opts.ms || 4500);
      if (v.kind !== 'shootout' && v.score === 180) big(`<div class="t">180!</div><div class="n">${esc(v.fullName)}</div><div class="s">Board ${v.board}</div>`, 's180');
      else if (v.finish && v.checkout >= 100) big(`<div class="t">High Finish ${v.checkout}</div><div class="n">${esc(v.fullName)}</div><div class="s">${d} · Board ${v.board}</div>`, 'hf');
      else if (v.done && v.finish) big(`<div class="t" style="font-size:.55em">${esc(v.fullName)}</div><div class="n">gewinnt ${v.legsMe}:${v.legsOpp} gegen ${esc(v.opponent)}</div>`, 'win');
    });
  }

  function bracketCols(finals, tree) {
    const ms = finals.filter((m) => m.tree === tree);
    const rounds = {};
    ms.forEach((m) => { const k = m.third ? 'p3' : m.roundIdx; (rounds[k] = rounds[k] || []).push(m); });
    const keys = Object.keys(rounds).filter((k) => k !== 'p3').map(Number).sort((a, b) => a - b);
    return { rounds, keys, p3: rounds.p3 ? rounds.p3[0] : null };
  }

  function bracketHTML(finals, tree) {
    const { rounds, keys, p3 } = bracketCols(finals, tree);
    if (!keys.length) return '<p class="muted">Noch nicht erzeugt.</p>';
    return `<div class="bracket">${keys.map((k, i) => {
      const list = rounds[k].sort((a, b) => a.idx - b.idx);
      const last = i === keys.length - 1;
      return `<div class="col"><h4>${esc(list[0].roundName)}</h4>${list.map((m) => matchHTML(m, { seeds: k === 0 })).join('')}
        ${last && p3 ? `<h4 style="margin-top:18px">Spiel um Platz 3</h4>${matchHTML(p3)}` : ''}</div>`;
    }).join('')}</div>`;
  }

  return { esc, api, live, toast, legsText, playerMatchesHTML, bindStandings, throwFx, dartboardSVG, dartLabel, boardTile, matchHTML, standingsHTML, bracketHTML, bracketCols, score, name };
})();
