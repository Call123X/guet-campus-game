// 用 CDP 给页面截图，同时把 console 错误抓回来
// 用法: node tools/shot.mjs <url> <out.png> [waitMs] [width] [height]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const url = process.argv[2];
const out = process.argv[3] || 'shot.png';
const waitMs = Number(process.argv[4] || 5000);
const width = Number(process.argv[5] || 1440);
const height = Number(process.argv[6] || 900);
const PORT = Number(process.env.CDP_PORT || (9400 + Math.floor(Math.random() * 400)));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--no-sandbox', '--hide-scrollbars', '--mute-audio',
  `--user-data-dir=${process.env.CHROME_PROFILE || '/tmp/chrome-shot-profile'}`,
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  `--remote-debugging-port=${PORT}`,
  `--window-size=${width},${height}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('chrome 没起来');
}

const wsUrl = await getWs();
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = ev => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(msg.params.type + ': ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id;
  pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params }));
});

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(waitMs);

const preExpr = process.argv[7];
if (preExpr) {
  const pre = await send('Runtime.evaluate', { expression: preExpr, returnByValue: true, awaitPromise: true });
  console.log('PRE:', JSON.stringify(pre.result.value ?? pre.result.description));
  await sleep(Number(process.env.PRE_WAIT || 2600));   // 软件渲染只有几帧/秒，多等一会儿让画面跟上
}

const info = await send('Runtime.evaluate', {
  expression: `JSON.stringify({ ok: !!window.__game, err: window.__bootError || null,
    fps: document.getElementById('fps')?.textContent,
    stats: window.__game ? window.__game.world.stats : null })`,
  returnByValue: true,
});
console.log('PAGE:', info.result.value);
if (logs.length) console.log('LOGS:\n' + logs.slice(0, 40).join('\n'));

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log('saved', out);

ws.close();
chrome.kill('SIGKILL');
process.exit(0);