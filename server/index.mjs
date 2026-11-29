// 联机服务：静态托管 + 15Hz 位置同步 + AOI（只同步附近的人）
// 运行：node server/index.mjs      默认 http://127.0.0.1:8123
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { attach } from './ws.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT || 8123);
const HOST = process.env.HOST || '0.0.0.0';

const TICK = Number(process.env.TICK || 15);        // 每秒同步多少次
const AOI = Number(process.env.AOI || 140);         // 只同步这个半径内的人（米）
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS || 100);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------ 静态托管 */
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let file = path.join(ROOT, url);
  // 防止 ../ 跑出去
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }

  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) file = path.join(file, 'index.html');
    fs.readFile(file, (e, buf) => {
      if (e) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('404 ' + url); return; }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'no-cache',
      });
      res.end(buf);
    });
  });
});

/* ------------------------------------------------------------ 房间 */
const players = new Map();
let nextId = 1;

const FLAG_RIDING = 1, FLAG_SWIM = 2, FLAG_WHEELIE = 4;

function sendJson(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* 忽略 */ }
}

function encodeSnapshot(list) {
  // [type u8][count u8] 然后每项 19 字节：id u16, x f32, y f32, z f32, yaw f32, flags u8
  const buf = Buffer.allocUnsafe(2 + list.length * 19);
  buf[0] = 0x02;
  buf[1] = list.length;
  let o = 2;
  for (const p of list) {
    buf.writeUInt16LE(p.id, o); o += 2;
    buf.writeFloatLE(p.x, o); o += 4;
    buf.writeFloatLE(p.y, o); o += 4;
    buf.writeFloatLE(p.z, o); o += 4;
    buf.writeFloatLE(p.yaw, o); o += 4;
    buf.writeUInt8(p.flags, o); o += 1;
  }
  return buf.subarray(0, o);
}

attach(server, (ws, req) => {
  if (players.size >= MAX_PLAYERS) {
    sendJson(ws, { t: 'full' });
    ws.close(1013, 'server full');
    return;
  }
  const id = nextId++;
  if (nextId > 65535) nextId = 1;

  const p = {
    id, ws, name: '同学' + id, x: 0, y: 0, z: 0, yaw: 0, flags: 0, joined: Date.now(),
  };
  players.set(id, p);

  sendJson(ws, {
    t: 'welcome',
    id,
    tick: TICK,
    aoi: AOI,
    players: [...players.values()].filter(o => o.id !== id).map(o => ({ id: o.id, name: o.name })),
  });
  for (const o of players.values()) {
    if (o.id !== id) sendJson(o.ws, { t: 'join', id, name: p.name });
  }

  ws.on('message', text => {
    try {
      const msg = JSON.parse(text.toString('utf8'));
      if (msg.t === 'hello' && typeof msg.name === 'string') {
        p.name = msg.name.slice(0, 16);
        for (const o of players.values()) {
          if (o.id !== id) sendJson(o.ws, { t: 'rename', id, name: p.name });
        }
      } else if (msg.t === 'chat' && typeof msg.text === 'string') {
        const line = { t: 'chat', id, name: p.name, text: msg.text.slice(0, 80) };
        for (const o of players.values()) sendJson(o.ws, line);
      }
    } catch (e) { /* 非法消息丢掉 */ }
  });

  ws.on('binary', buf => {
    // [type 0x03][x f32][y f32][z f32][yaw f32][flags u8]
    if (buf.length < 18 || buf[0] !== 0x03) return;
    p.x = buf.readFloatLE(1);
    p.y = buf.readFloatLE(5);
    p.z = buf.readFloatLE(9);
    p.yaw = buf.readFloatLE(13);
    p.flags = buf.readUInt8(17);
    p.lastSeen = Date.now();
  });

  ws.on('close', () => {
    players.delete(id);
    for (const o of players.values()) sendJson(o.ws, { t: 'leave', id });
  });
});

/* ------------------------------------------------------------ 广播 */
setInterval(() => {
  if (!players.size) return;
  const all = [...players.values()];
  const now = Date.now();

  for (const p of all) {
    if (p.ws.closed) continue;
    // AOI：只发视野附近的人，自己不发（本地就是自己）
    const near = [];
    for (const o of all) {
      if (o.id === p.id) continue;
      const dx = o.x - p.x, dz = o.z - p.z;
      if (dx * dx + dz * dz <= AOI * AOI) near.push(o);
    }
    if (near.length > 40) near.length = 40;      // 再远就截断，避免极端情况
    p.ws.send(encodeSnapshot(near));
  }

  // 顺手清理 3 分钟没动静的连接
  for (const o of all) {
    if (o.lastSeen && now - o.lastSeen > 180000) o.ws.close(1001, 'timeout');
  }
}, Math.round(1000 / TICK));

server.listen(PORT, HOST, () => {
  console.log(`网上桂电 · 联机服务`);
  console.log(`  页面   http://127.0.0.1:${PORT}/`);
  console.log(`  同步   ${TICK}Hz · AOI ${AOI}m · 上限 ${MAX_PLAYERS} 人`);
});