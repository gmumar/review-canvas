// Opens a page in headless Chrome and checks that the element under each card's centre is the card button.
// Usage: node scripts/click-check.mjs <url> [selector]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, selector = '.cd'] = process.argv.slice(2);
if (!url) { console.error('usage: click-check.mjs <url> [selector]'); process.exitCode = 2; }
else {
  const chrome = process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome';
  const profile = mkdtempSync(join(tmpdir(), 'rc-click-'));
  const port = 9300 + Math.floor(Math.random() * 500);
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
  try {
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* not up yet */ }
    }
    if (!target) throw new Error('chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0;
    const send = (method, params = {}) => new Promise((resolve) => {
      const n = ++id;
      const on = (ev) => { const m = JSON.parse(ev.data); if (m.id === n) { ws.removeEventListener('message', on); resolve(m.result); } };
      ws.addEventListener('message', on);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 4000));
    const expr = `(() => { const cs = [...document.querySelectorAll(${JSON.stringify(selector)})]; return JSON.stringify(cs.map((c) => { const b = c.getBoundingClientRect(); const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return { text: c.textContent.slice(0, 24), hit: !!hit && (hit === c || c.contains(hit)) }; })); })()`;
    const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    const cards = JSON.parse(res.result.value);
    console.log(`${cards.filter((c) => c.hit).length}/${cards.length} cards receive clicks`);
    for (const c of cards.filter((x) => !x.hit)) console.log('  blocked:', c.text);
    // Click the first card for real (mouse events at its centre) and report the new hash.
    const first = await send('Runtime.evaluate', { expression: `(() => { const b = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return b ? JSON.stringify([b.x + b.width / 2, b.y + b.height / 2]) : null; })()`, returnByValue: true });
    if (first.result.value) {
      const [x, y] = JSON.parse(first.result.value);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 1500));
      const h = await send('Runtime.evaluate', { expression: 'location.hash', returnByValue: true });
      console.log('after click, hash =', JSON.stringify(h.result.value));
    }
    ws.close();
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(profile, { recursive: true, force: true });
  }
}
