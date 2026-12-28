// Ton für Beamer und Board-Tablet: Sounds und Sprachausgabe, ohne Bibliotheken.
// Sounds: eigene MP3s (hochgeladen im Admin → Infoscreen oder im Image unter public/sounds; <anlass>.mp3, Varianten <anlass>-2.mp3 …, zufällig gewählt);
// fehlt eine Datei, wird ein Ersatzton im Browser erzeugt (Web Audio).
// Anlässe: 180, bull, highfinish, matchdart, bust, sieg, sieger, aufruf
// Browser spielen Ton erst nach einem Klick auf die Seite: unlock() beim Klick aufrufen.
window.Ton = (() => {
  let ctx = null, files = null, voice = null, warmed = false;
  const speakQ = [];
  let speaking = false;

  function ac() {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    if (ctx.state === 'suspended' && ctx.resume) { const r = ctx.resume(); if (r && r.catch) r.catch(() => {}); } // altes webkitAudioContext: evtl. ohne Promise
    return ctx;
  }
  function unlock() {
    ac();
    // Sprachausgabe einmal leer anstoßen (iOS/Safari verlangt das innerhalb eines Klicks)
    if (warmed) return; warmed = true;
    try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); } } catch { /* egal */ }
  }
  const ready = () => !!ctx && ctx.state === 'running';

  async function loadFiles() {
    if (files) return files;
    try { files = (await (await fetch('/api/sounds')).json()).files || []; } catch { files = []; }
    return files;
  }
  loadFiles();
  window.addEventListener('sounds', () => { files = null; loadFiles(); });

  // ---------- Ersatztöne ----------
  function tone(t, f, dur, { type = 'sine', vol = 0.25, attack = 0.01, f2 = null, filter = null } = {}) {
    const c = ac(); if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = o;
    if (filter) { const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = filter; o.connect(fl); node = fl; }
    node.connect(g); g.connect(c.destination);
    o.start(t); o.stop(t + dur + 0.05);
  }
  // Blechbläser-artig: Sägezahn durch Tiefpass, zwei leicht verstimmte Stimmen
  const brass = (t, f, dur, vol = 0.12) => { tone(t, f, dur, { type: 'sawtooth', vol, attack: 0.03, filter: 2200 }); tone(t, f * 1.004, dur, { type: 'sawtooth', vol: vol * 0.8, attack: 0.03, filter: 1800 }); };
  const N = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDI-Note → Hz
  const SYNTH = {
    180(t) { [[60, 0, 0.18], [64, 0.18, 0.18], [67, 0.36, 0.18], [72, 0.54, 0.9]].forEach(([n, d, l]) => { brass(t + d, N(n), l); brass(t + d, N(n - 12), l, 0.07); }); [72, 76, 79].forEach((n) => tone(t + 0.54, N(n), 1.0, { type: 'triangle', vol: 0.06 })); },
    sieger(t) { [[67, 0, 0.2], [67, 0.2, 0.2], [67, 0.4, 0.2], [72, 0.6, 0.6], [69, 1.25, 0.25], [72, 1.5, 0.25], [76, 1.75, 1.4]].forEach(([n, d, l]) => { brass(t + d, N(n), l); brass(t + d, N(n - 12), l, 0.07); }); },
    highfinish(t) { [72, 76, 79, 84].forEach((n, i) => tone(t + i * 0.09, N(n), 0.5, { type: 'triangle', vol: 0.18 })); },
    bull(t) { tone(t, 300, 0.35, { type: 'sine', vol: 0.2, f2: 1400 }); [84, 88, 91].forEach((n, i) => tone(t + 0.35 + i * 0.07, N(n), 0.7, { type: 'triangle', vol: 0.15 })); },
    matchdart(t) { [0, 0.28, 1.0, 1.28].forEach((d, i) => tone(t + d, i % 2 ? 62 : 70, 0.22, { vol: 0.5, attack: 0.005 })); },
    bust(t) { [[58, 0], [57, 0.32], [56, 0.64]].forEach(([n, d]) => brass(t + d, N(n), 0.3, 0.1)); brass(t + 0.96, N(55), 0.9, 0.1); },
    sieg(t) { [1, 2.76, 5.4, 8.93].forEach((m, i) => tone(t, 110 * m, 3.5 / (i + 1), { vol: 0.22 / (i + 1), attack: 0.005 })); },
    aufruf(t) { tone(t, N(76), 0.9, { vol: 0.22 }); tone(t + 0.45, N(72), 1.3, { vol: 0.22 }); },
  };

  // Sound abspielen; liefert die ungefähre Dauer in ms (für eine anschließende Ansage)
  async function play(name) {
    const list = (await loadFiles()).filter((f) => f === `${name}.mp3` || f.startsWith(`${name}-`));
    if (list.length) {
      const a = new Audio(`/static/sounds/${list[Math.floor(Math.random() * list.length)]}`);
      const dur = await new Promise((res) => {
        a.addEventListener('loadedmetadata', () => res(a.duration * 1000), { once: true });
        a.addEventListener('error', () => res(0), { once: true });
        setTimeout(() => res(1500), 1500);
      });
      a.play().catch(() => {});
      return dur;
    }
    const c = ac(); if (!c || !SYNTH[name]) return 0;
    SYNTH[name](c.currentTime + 0.02);
    return { 180: 1600, sieger: 3200, highfinish: 700, bull: 1200, matchdart: 1600, bust: 1900, sieg: 2500, aufruf: 1800 }[name] || 1000;
  }

  // ---------- Sprachausgabe (deutsch) ----------
  function pickVoice() {
    if (!window.speechSynthesis) return null;
    const vs = speechSynthesis.getVoices().filter((v) => /^de(-|_|$)/i.test(v.lang));
    // natürlich klingende Stimmen bevorzugen (Edge „Natural“, Google, macOS „Anna“/„Helena“)
    return vs.find((v) => /natural|online/i.test(v.name)) || vs.find((v) => /google/i.test(v.name)) || vs.find((v) => /anna|helena|katja|petra|markus/i.test(v.name)) || vs[0] || null;
  }
  if (window.speechSynthesis) { voice = pickVoice(); if (speechSynthesis.addEventListener) speechSynthesis.addEventListener('voiceschanged', () => { voice = pickVoice(); }); }

  function nextSpeak() {
    if (speaking || !speakQ.length || !window.speechSynthesis) return;
    const it = speakQ.shift();
    speaking = true;
    const done = () => { speaking = false; clearTimeout(guard); setTimeout(nextSpeak, 250); };
    const go = () => {
      const u = new SpeechSynthesisUtterance(it.raw ? it.text : speakable(it.text));
      u.lang = 'de-DE'; if (voice) u.voice = voice;
      u.rate = it.rate || 1; u.volume = it.volume === undefined || it.volume === null ? 1 : it.volume;
      u.onend = done; u.onerror = done;
      speechSynthesis.speak(u);
    };
    // Sicherheitsnetz, falls ein Browser onend verschluckt
    const guard = setTimeout(done, 3000 + it.text.length * 120 + (it.delay || 0));
    if (it.sound) play(it.sound).then((ms) => setTimeout(go, Math.max(300, ms - 300)));
    else go();
  }
  // „18. Simon“ oder „Board 3. Max“ liest die deutsche Sprachausgabe als Ordinalzahl („achtzehnte“, „dritte“).
  // Deshalb wird ein Punkt direkt hinter einer Zahl (vor Leerzeichen oder Textende) zum Komma: gleiche Pause, Grundzahl.
  // Uhrzeiten wie 19.30 bleiben unberührt. Freie Texte (Durchsagen) mit raw: true – dort kann „5. Turnier“ gewollt sein.
  const speakable = (t) => String(t).replace(/(\d)\.(?=\s|$)/g, '$1,');
  // Text ansagen (in Warteschlange); opts: raw = Text unverändert sprechen, sound = vorher abspielen, rate, volume, jetzt = Warteschlange überspringen,
  // tag = ältere, noch nicht gesprochene Ansagen mit gleichem tag verwerfen (z. B. bei der Auslosung)
  function say(text, opts = {}) {
    if (!text || !window.speechSynthesis) return;
    const it = { text, ...opts };
    if (opts.tag) for (let i = speakQ.length - 1; i >= 0; i--) if (speakQ[i].tag === opts.tag) speakQ.splice(i, 1);
    if (opts.jetzt) speakQ.unshift(it); else speakQ.push(it);
    // zu lange Schlange (z. B. nach Verbindungsabbruch): nur die letzten Ansagen behalten
    while (speakQ.length > 8) speakQ.shift();
    nextSpeak();
  }
  // nur den Ersatzton eines Anlasses spielen (Probehören im Admin)
  function synth(name) { const c = ac(); if (c && SYNTH[name]) SYNTH[name](c.currentTime + 0.02); }
  return { unlock, ready, play, synth, say, canSpeak: () => !!window.speechSynthesis };
})();
