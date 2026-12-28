// Erzeugt die PDFs aus den HTML-Anleitungen mit Chrome/Chromium (headless, --remote-debugging-port).
//   chrome-headless-shell --remote-debugging-port=9333 --no-sandbox about:blank &
//   docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD":/repo -w /repo -e HOST_DIR="$PWD" \
//     node:22-alpine node docs/anleitung/tools/pdf.mjs [teilnehmer schiri …]
// HOST_DIR = Pfad des Repos so, wie ihn der Browser sieht (läuft er nicht im selben Container).
import { connect } from './cdp.mjs';
import fs from 'fs';

const DOCS = { teilnehmer: 'Anleitung-Teilnehmer', schiri: 'Anleitung-Schiri', turnierleitung: 'Anleitung-Turnierleitung', installation: 'Anleitung-Installation', geraete: 'Anleitung-Board-Geraete' };
const here = new URL('..', import.meta.url).pathname;             // docs/anleitung/ in diesem Prozess
const repo = new URL('../../..', import.meta.url).pathname;
const hostDir = (process.env.HOST_DIR || repo).replace(/\/$/, '') + '/docs/anleitung/';
const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(DOCS);
fs.mkdirSync(here + 'pdf', { recursive: true });

const c = await connect(Number(process.env.CDP_PORT || 9333));
for (const k of want) {
  if (!DOCS[k]) { console.log('unbekannt:', k); continue; }
  await c.go('file://' + hostDir + k + '.html', 500);
  await c.ev('document.fonts.ready.then(() => Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))))');
  await c.sleep(300);
  const r = await c.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false });
  const out = here + 'pdf/' + DOCS[k] + '.pdf';
  fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
  console.log('✓', out.replace(repo, ''), Math.round(fs.statSync(out).size / 1024) + ' KB');
}
await c.close();
process.exit(0);
