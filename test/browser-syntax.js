'use strict';
// Browser-Code muss auch auf älteren iPads laufen (iPadOS 12/13, Safari < 13.4: kein ?? und kein ?.).
// Ein Syntaxfehler in common.js legt sonst jede Seite lahm (Board-Tablet bleibt bei „Lädt …“).
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const files = [
  ...fs.readdirSync(path.join(root, 'public/js')).filter((f) => f.endsWith('.js') && f !== 'qrcode.js').map((f) => 'public/js/' + f),
  'src/scoring.js',
  ...fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.html')).map((f) => 'public/' + f),
];
const bad = [];
for (const f of files) {
  let src = fs.readFileSync(path.join(root, f), 'utf8');
  if (f.endsWith('.html')) {
    const scripts = [...src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    // Safari 16 (iPadOS 16): Funktionen in einem nackten Block { … } sehen später dessen const/let nicht mehr
    // („Can't find variable: $“) → Seiten-Skripte in (function () { … })(); packen
    scripts.forEach((sc) => { if (/^\s*\{/.test(sc)) bad.push(`${f}: Skript beginnt mit nacktem Block { … } – stattdessen (function () { … })();`); });
    src = scripts.join('\n');
  }
  src.split('\n').forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (/\?\?|\?\.(?=[\w$[(])/.test(code)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
  });
}
if (bad.length) { console.error('Nicht für ältere Safari (?? bzw. ?., nackter Block):\n' + bad.join('\n')); process.exit(1); }
console.log(`browser-syntax: ok (${files.length} Dateien ohne ?? und ?.)`);
