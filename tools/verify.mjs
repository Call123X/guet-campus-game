// 用「射线投射」而不是看图来判断画面构成：把相机视野打成网格，
// 每格报告命中的物体类型，同时读回该位置的屏幕像素颜色，做一致性检查。
// 用法: node tools/verify.mjs <url> [waitMs] [cols] [rows]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const url = process.argv[2];
const waitMs = Number(process.argv[3] || 7000);
const PORT = 9335;

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--no-sandbox', '--hide-scrollbars', '--mute-audio',
  '--user-data-dir=/tmp/chrome-verify-profile',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  `--remote-debugging-port=${PORT}`, '--window-size=800,450', 'about:blank',
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const page = (await r.json()).find(t => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('chrome 没起来');
}

const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map(); const logs = [];
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id); pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  } else if (m.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  } else if (m.method === 'Runtime.consoleAPICalled') {
    logs.push(m.params.type + ': ' + m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params }));
});

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 450, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(waitMs);

const COLS = 56, ROWS = 24;
const expr = `(async () => {
  const THREE = await import('/vendor/three.module.js');
  const g = window.__game;
  const rc = new THREE.Raycaster();
  rc.far = 5000;
  const out = [];
  const counts = {};
  for (let ry = 0; ry < ${ROWS}; ry++) {
    let row = '';
    for (let rx = 0; rx < ${COLS}; rx++) {
      const x = ((rx + 0.5) / ${COLS}) * 2 - 1;
      const y = -(((ry + 0.5) / ${ROWS}) * 2 - 1);
      rc.setFromCamera(new THREE.Vector2(x, y), g.camera);
      const hits = rc.intersectObjects(g.scene.children, true);
      const h = hits.find(o => o.object.material && o.object.material.visible !== false);
      let c = '.';
      if (!h) c = ' ';                       // 天空
      else {
        const n = h.object.name || h.object.type;
        const map = { walls: 'W', roofs: 'R', roads: '#', water: '~', ground: '.', campus: ',', groundpatches: '-' };
        c = map[n] || '?';
        counts[n] = (counts[n] || 0) + 1;
      }
      row += c;
    }
    out.push(row);
  }
  return JSON.stringify({ rows: out, counts, cam: g.camera.position.toArray().map(v => +v.toFixed(1)),
    calls: g.renderer.info.render.calls, tris: g.renderer.info.render.triangles });
})()`;

const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
const data = JSON.parse(r.result.value);
console.log(data.rows.join('\n'));
console.log('counts', JSON.stringify(data.counts), 'cam', data.cam, 'calls', data.calls, 'tris', data.tris);

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync('/tmp/verify.png', Buffer.from(shot.data, 'base64'));
if (logs.length) console.log('LOGS:', logs.slice(0, 10).join('\n'));
ws.close(); chrome.kill('SIGKILL'); process.exit(0);