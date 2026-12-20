// Kleiner CDP-Helfer für Screenshots und PDF (Chrome/Chromium mit --remote-debugging-port).
// Ohne Abhängigkeiten, braucht Node ≥ 22 (globales WebSocket).
export async function connect(port = 9333) {
  const host = process.env.CDP_HOST || '127.0.0.1';
  const t = await (await fetch(`http://${host}:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); let id = 0; const pend = new Map();
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
    if (d.method === 'Runtime.exceptionThrown') console.log('  JS-Fehler:', d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  await new Promise((r) => (ws.onopen = r));
  await send('Runtime.enable'); await send('Page.enable');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const size = (width, height, mobile = false, scale = 1) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
  const go = async (url, wait = 1500) => { await send('Page.navigate', { url }); await sleep(wait); };
  const shot = async (file, clip) => {
    const fs = await import('fs');
    const s = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { scale: 1, ...clip } } : {}) });
    fs.writeFileSync(file, Buffer.from(s.data, 'base64'));
  };
  const close = () => fetch(`http://${host}:${port}/json/close/${t.id}`).catch(() => {});
  return { send, ev, size, go, shot, sleep, close };
}
