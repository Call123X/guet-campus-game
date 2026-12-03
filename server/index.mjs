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


/* ------------------------------------------------------------ 地图编辑 API */
const DATA_DIR = path.join(ROOT, 'data');
const CAMPUS_FILE = path.join(DATA_DIR, 'campus.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAX_BODY = 32 * 1024 * 1024;

function sendJsonRes(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 只做结构校验，不猜业务含义：路径、数值、必填字段 */
function validateCampus(d) {
  const errs = [];
  if (!d || typeof d !== 'object') return ['不是对象'];
  if (!d.meta || !Array.isArray(d.meta.campus)) errs.push('meta.campus 缺失');
  const pointOK = (pt) => Array.isArray(pt) && pt.length >= 2 && isFinite(pt[0]) && isFinite(pt[1]);

  const checkPoly = (arr, name, minPt) => {
    if (!Array.isArray(arr)) { errs.push(name + ' 不是数组'); return; }
    arr.forEach((it, i) => {
      if (!it || !Array.isArray(it.p)) { errs.push(`${name}[${i}].p 缺失`); return; }
      if (it.p.length < minPt) errs.push(`${name}[${i}] 点数不足 ${minPt}`);
      for (const pt of it.p) {
        if (!pointOK(pt)) { errs.push(`${name}[${i}] 有非法坐标`); break; }
      }
    });
  };

  checkPoly(d.buildings, 'buildings', 3);
  checkPoly(d.roads, 'roads', 2);
  checkPoly(d.water, 'water', 3);
  checkPoly(d.ground, 'ground', 3);
  checkPoly(d.pitches, 'pitches', 3);
  if (Array.isArray(d.labels)) {
    d.labels.forEach((l, i) => {
      if (!isFinite(l.x) || !isFinite(l.z)) errs.push(`labels[${i}] 坐标非法`);
    });
  }
  return errs.slice(0, 20);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function atomicWrite(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** 数据版本号：campus.json 和贴图目录的修改时间合起来算 */
function dataVersion() {
  let v = 0;
  try { v = Math.max(v, fs.statSync(CAMPUS_FILE).mtimeMs); } catch (e) { /* 没有文件 */ }
  try {
    for (const f of fs.readdirSync(TEX_DIR)) {
      try { v = Math.max(v, fs.statSync(path.join(TEX_DIR, f)).mtimeMs); } catch (e) { /* 忽略 */ }
    }
  } catch (e) { /* 目录还不存在 */ }
  return Math.round(v);
}

function handleApi(req, res, url) {
  if (url === '/api/version' && req.method === 'GET') {
    sendJsonRes(res, 200, { ok: true, v: dataVersion() });
    return;
  }

  if (url === '/api/campus' && req.method === 'GET') {
    fs.readFile(CAMPUS_FILE, (e, buf) => {
      if (e) return sendJsonRes(res, 404, { ok: false, error: 'campus.json 不存在' });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(buf);
    });
    return;
  }

  if (url === '/api/campus' && req.method === 'POST') {
    readBody(req).then((text) => {
      let data;
      try { data = JSON.parse(text); } catch (e) { return sendJsonRes(res, 400, { ok: false, error: 'JSON 解析失败: ' + e.message }); }
      const errs = validateCampus(data);
      if (errs.length) return sendJsonRes(res, 400, { ok: false, error: '数据校验失败', details: errs });

      // 先备份旧的
      let backup = null;
      try {
        if (fs.existsSync(CAMPUS_FILE)) {
          fs.mkdirSync(BACKUP_DIR, { recursive: true });
          backup = `campus-${stamp()}.json`;
          fs.copyFileSync(CAMPUS_FILE, path.join(BACKUP_DIR, backup));
          // 只留最近 40 份
          const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('campus-')).sort();
          for (const f of files.slice(0, Math.max(0, files.length - 40))) {
            try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (e) { /* 忽略 */ }
          }
        }
      } catch (e) {
        console.warn('备份失败（继续保存）', e.message);
      }

      try {
        atomicWrite(CAMPUS_FILE, JSON.stringify(data));
      } catch (e) {
        return sendJsonRes(res, 500, { ok: false, error: '写入失败: ' + e.message });
      }
      sendJsonRes(res, 200, {
        ok: true, backup,
        counts: {
          buildings: data.buildings?.length || 0,
          roads: data.roads?.length || 0,
          water: data.water?.length || 0,
          ground: data.ground?.length || 0,
          pitches: data.pitches?.length || 0,
          labels: data.labels?.length || 0,
        },
      });
    }).catch((e) => sendJsonRes(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (url === '/api/backups' && req.method === 'GET') {
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.startsWith('campus-')).sort().reverse();
      const list = files.map((f) => {
        const st = fs.statSync(path.join(BACKUP_DIR, f));
        return { name: f, size: st.size, mtime: st.mtimeMs };
      });
      sendJsonRes(res, 200, { ok: true, backups: list });
    } catch (e) {
      sendJsonRes(res, 500, { ok: false, error: e.message });
    }
    return;
  }

  if (url === '/api/restore' && req.method === 'POST') {
    readBody(req).then((text) => {
      let body;
      try { body = JSON.parse(text); } catch (e) { return sendJsonRes(res, 400, { ok: false, error: 'JSON 解析失败' }); }
      const name = String(body.name || '');
      // 只允许 backups 目录里的时间戳文件名，防路径穿越
      if (!/^campus-\d{8}-\d{6}\.json$/.test(name)) {
        return sendJsonRes(res, 400, { ok: false, error: '备份名不合法' });
      }
      const src = path.join(BACKUP_DIR, name);
      if (!fs.existsSync(src)) return sendJsonRes(res, 404, { ok: false, error: '备份不存在' });
      try {
        atomicWrite(CAMPUS_FILE, fs.readFileSync(src, 'utf8'));
      } catch (e) {
        return sendJsonRes(res, 500, { ok: false, error: e.message });
      }
      sendJsonRes(res, 200, { ok: true, restored: name });
    }).catch((e) => sendJsonRes(res, 400, { ok: false, error: e.message }));
    return;
  }

  sendJsonRes(res, 404, { ok: false, error: 'unknown api' });
}


/* ------------------------------------------------------------ 贴图 API */
const TEX_DIR = path.join(ROOT, 'assets', 'tex');
const TEX_BACKUP = path.join(DATA_DIR, 'tex-backups');
const TEX_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function readBodyBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('文件太大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function safeTexName(name) {
  const base = path.basename(String(name || ''));
  if (!base || base !== String(name || '')) return null;
  if (!TEX_EXT.has(path.extname(base).toLowerCase())) return null;
  return base;
}

function handleTexApi(req, res, url, query) {
  if (url === '/api/textures' && req.method === 'GET') {
    try {
      fs.mkdirSync(TEX_DIR, { recursive: true });
      const files = fs.readdirSync(TEX_DIR)
        .filter((f) => TEX_EXT.has(path.extname(f).toLowerCase()))
        .map((f) => {
          const st = fs.statSync(path.join(TEX_DIR, f));
          return { name: f, size: st.size, mtime: st.mtimeMs };
        });
      sendJsonRes(res, 200, { ok: true, dir: 'assets/tex', files });
    } catch (e) { sendJsonRes(res, 500, { ok: false, error: e.message }); }
    return;
  }

  if (url === '/api/texture' && req.method === 'POST') {
    const name = safeTexName(query.get('name'));
    if (!name) return sendJsonRes(res, 400, { ok: false, error: '文件名不合法（只允许 jpg/png/webp）' });
    readBodyBuffer(req, 24 * 1024 * 1024).then((buf) => {
      if (!buf.length) return sendJsonRes(res, 400, { ok: false, error: '空文件' });
      const target = path.join(TEX_DIR, name);
      let backup = null;
      try {
        if (fs.existsSync(target)) {
          fs.mkdirSync(TEX_BACKUP, { recursive: true });
          backup = `tex-${stamp()}-${name}`;
          fs.copyFileSync(target, path.join(TEX_BACKUP, backup));
          const files = fs.readdirSync(TEX_BACKUP).filter((f) => f.startsWith('tex-')).sort();
          for (const f of files.slice(0, Math.max(0, files.length - 60))) {
            try { fs.unlinkSync(path.join(TEX_BACKUP, f)); } catch (e) { /* 忽略 */ }
          }
        }
        atomicWrite(target, buf);
      } catch (e) {
        return sendJsonRes(res, 500, { ok: false, error: '写入失败: ' + e.message });
      }
      sendJsonRes(res, 200, { ok: true, name, backup, size: buf.length });
    }).catch((e) => sendJsonRes(res, 400, { ok: false, error: e.message }));
    return;
  }

  if (url === '/api/texture-backups' && req.method === 'GET') {
    try {
      fs.mkdirSync(TEX_BACKUP, { recursive: true });
      const files = fs.readdirSync(TEX_BACKUP).filter((f) => f.startsWith('tex-')).sort().reverse();
      sendJsonRes(res, 200, {
        ok: true,
        backups: files.slice(0, 80).map((f) => {
          const st = fs.statSync(path.join(TEX_BACKUP, f));
          return { name: f, size: st.size, mtime: st.mtimeMs };
        }),
      });
    } catch (e) { sendJsonRes(res, 500, { ok: false, error: e.message }); }
    return;
  }

  if (url === '/api/texture-restore' && req.method === 'POST') {
    readBody(req).then((text) => {
      let body;
      try { body = JSON.parse(text); } catch (e) { return sendJsonRes(res, 400, { ok: false, error: 'JSON 解析失败' }); }
      const name = String(body.name || '');
      if (!/^tex-\d{8}-\d{6}-[A-Za-z0-9_.-]+$/.test(name)) {
        return sendJsonRes(res, 400, { ok: false, error: '备份名不合法' });
      }
      const src = path.join(TEX_BACKUP, name);
      if (!fs.existsSync(src)) return sendJsonRes(res, 404, { ok: false, error: '备份不存在' });
      const target = path.join(TEX_DIR, name.replace(/^tex-\d{8}-\d{6}-/, ''));
      try { atomicWrite(target, fs.readFileSync(src)); }
      catch (e) { return sendJsonRes(res, 500, { ok: false, error: e.message }); }
      sendJsonRes(res, 200, { ok: true, restored: name });
    }).catch((e) => sendJsonRes(res, 400, { ok: false, error: e.message }));
    return;
  }

  sendJsonRes(res, 404, { ok: false, error: 'unknown api' });
}

/* ------------------------------------------------------------ 静态托管 */
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url.startsWith('/api/texture')) {
    const q = new URL(req.url || '/', 'http://x').searchParams;
    handleTexApi(req, res, url, q);
    return;
  }
  if (url.startsWith('/api/')) { handleApi(req, res, url); return; }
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
    lastPong: Date.now(), lastSeen: Date.now(),   // 初始要有值，否则心跳判断永远不成立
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

  ws.on('pong', () => { p.lastPong = Date.now(); });

  ws.on('close', () => {
    players.delete(id);
    for (const o of players.values()) sendJson(o.ws, { t: 'leave', id });
  });
});

/* ------------------------------------------------------------ 广播 */
const PING_EVERY = 10000;      // 每 10 秒 ping 一次
const PING_TIMEOUT = 35000;    // 35 秒没 pong 也没状态就断开
let lastPingAt = Date.now();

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

  // 心跳：掉线的客户端（强杀浏览器 / 断网）不会发 close，
  // 靠 ping/pong 才发现，否则会变成"幽灵玩家"一直占着人数
  if (now - lastPingAt > PING_EVERY) {
    lastPingAt = now;
    for (const o of all) {
      if (o.ws.closed) continue;
      o.ws.ping();
    }
  }
  for (const o of all) {
    if (o.ws.closed) continue;
    const seen = Math.max(o.lastPong || 0, o.lastSeen || 0);
    if (seen && now - seen > PING_TIMEOUT) o.ws.close(1001, 'timeout');
  }
}, Math.round(1000 / TICK));

server.listen(PORT, HOST, () => {
  console.log(`网上桂电 · 联机服务`);
  console.log(`  页面   http://127.0.0.1:${PORT}/`);
  console.log(`  同步   ${TICK}Hz · AOI ${AOI}m · 上限 ${MAX_PLAYERS} 人`);
});