// 客户端联机：WebSocket 收发 + 其他玩家的渲染与插值
import * as THREE from 'three';

const FLAG_RIDING = 1, FLAG_SWIM = 2, FLAG_WHEELIE = 4;

/* ---------------------------------------------------- 远端玩家模型 */
function avatarGeometry() {
  // 身体、头、两条腿、两条胳膊，合并成一个几何体，所有人共用
  const parts = [];
  const push = (geo, x, y, z) => { geo.translate(x, y, z); parts.push(geo); };

  const body = new THREE.CapsuleGeometry(0.155, 0.42, 4, 10);
  body.scale(1.05, 1, 0.66);
  push(body, 0, 1.16, 0);

  const head = new THREE.SphereGeometry(0.105, 12, 10);
  head.scale(0.94, 1.06, 0.96);
  push(head, 0, 1.66, 0);

  for (const s of [-1, 1]) {
    const leg = new THREE.CapsuleGeometry(0.062, 0.62, 4, 8);
    push(leg, s * 0.085, 0.45, 0);
    const arm = new THREE.CapsuleGeometry(0.048, 0.46, 4, 8);
    push(arm, s * 0.215, 1.12, 0);
  }

  // 简单合并：直接拼 position/normal 缓冲
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  let o = 0;
  for (const g of parts) {
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    const u = g.attributes.uv ? g.attributes.uv.array : new Float32Array(g.attributes.position.count * 2);
    pos.set(p, o * 3);
    nor.set(n, o * 3);
    uv.set(u, o * 2);
    o += g.attributes.position.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

const AVATAR_COLORS = [
  '#2e6f9e', '#c94f4f', '#3f7a5a', '#e0c060', '#8a5a8f',
  '#2f3a44', '#d98b3f', '#4b8fb0', '#b05a7a', '#6d8b3f',
];

function nameSprite(text) {
  const fs = 34, pad = 10;
  const c = document.createElement('canvas');
  const m = c.getContext('2d');
  m.font = `600 ${fs}px "PingFang SC", system-ui, sans-serif`;
  const w = Math.ceil(m.measureText(text).width) + pad * 2;
  const h = fs + pad * 2;
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.font = `600 ${fs}px "PingFang SC", system-ui, sans-serif`;
  g.fillStyle = 'rgba(12,18,24,0.72)';
  g.beginPath();
  const r = 10;
  g.moveTo(r, 0); g.arcTo(w, 0, w, h, r); g.arcTo(w, h, 0, h, r);
  g.arcTo(0, h, 0, 0, r); g.arcTo(0, 0, w, 0, r); g.closePath();
  g.fill();
  g.fillStyle = '#eaf2f8';
  g.textBaseline = 'middle';
  g.fillText(text, pad, h / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(w * 0.012, h * 0.012, 1);
  s.renderOrder = 21;
  return s;
}

/* --------------------------------------------------------- 联机类 */
export class Net {
  constructor(scene, { url, name }) {
    this.scene = scene;
    this.name = name;
    this.url = url;
    this.ws = null;
    this.id = null;
    this.tick = 15;
    this.remotes = new Map();       // id -> { mesh, label, buf: [], last }
    this.geo = avatarGeometry();
    this.connected = false;
    this.onStatus = () => {};
    this.onChat = () => {};
    this.onCount = () => {};
    this._lastSend = 0;
  }

  connect() {
    return new Promise((resolve, reject) => {
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const fail = setTimeout(() => { if (!this.connected) { ws.close(); reject(new Error('连接超时')); } }, 8000);

      ws.onopen = () => {
        this.send(JSON.stringify({ t: 'hello', name: this.name }));
      };
      ws.onmessage = ev => {
        if (typeof ev.data === 'string') { this._onText(JSON.parse(ev.data), resolve, clearTimeout, fail); return; }
        this._onBinary(new DataView(ev.data));
      };
      ws.onerror = () => { this.onStatus('error'); };
      ws.onclose = () => {
        this.connected = false;
        this.onStatus('closed');
      };
    });
  }

  _onText(msg, resolve) {
    if (msg.t === 'welcome') {
      this.id = msg.id;
      this.tick = msg.tick || 15;
      this.connected = true;
      this.onStatus('ok');
      for (const p of msg.players || []) this.addRemote(p.id, p.name);
      resolve({ id: this.id });
    } else if (msg.t === 'join') {
      this.addRemote(msg.id, msg.name);
    } else if (msg.t === 'rename') {
      const r = this.remotes.get(msg.id);
      if (r) { r.name = msg.name; }
    } else if (msg.t === 'leave') {
      this.removeRemote(msg.id);
    } else if (msg.t === 'chat') {
      this.onChat(msg);
    } else if (msg.t === 'full') {
      this.onStatus('full');
    }
    this.onCount(this.remotes.size + 1);
  }

  _onBinary(dv) {
    if (dv.byteLength < 2) return;
    const type = dv.getUint8(0);
    if (type !== 0x02) return;
    const count = dv.getUint8(1);
    const now = performance.now();
    const seen = new Set();
    let o = 2;
    for (let i = 0; i < count; i++) {
      const id = dv.getUint16(o, true); o += 2;
      const x = dv.getFloat32(o, true); o += 4;
      const y = dv.getFloat32(o, true); o += 4;
      const z = dv.getFloat32(o, true); o += 4;
      const yaw = dv.getFloat32(o, true); o += 4;
      const flags = dv.getUint8(o); o += 1;
      seen.add(id);
      let r = this.remotes.get(id);
      if (!r) r = this.addRemote(id, '同学' + id);
      if (!r) continue;
      r.buf.push({ t: now, x, y, z, yaw, flags });
      if (r.buf.length > 6) r.buf.shift();
      r.flags = flags;
    }
    // 视野外消失的人先留着，5 秒没更新再删
    for (const [id, r] of this.remotes) {
      if (!seen.has(id) && now - r.lastSeen > 5000) this.removeRemote(id);
    }
  }

  addRemote(id, name) {
    if (id === this.id) return null;
    const mat = new THREE.MeshStandardMaterial({
      color: AVATAR_COLORS[id % AVATAR_COLORS.length],
      roughness: 0.85, metalness: 0,
    });
    const mesh = new THREE.Mesh(this.geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const label = nameSprite(name || ('同学' + id));
    label.position.y = 2.05;
    mesh.add(label);
    this.scene.add(mesh);
    const r = { mesh, label, name, buf: [], flags: 0, lastSeen: performance.now(), box: new THREE.Vector3() };
    this.remotes.set(id, r);
    this.onCount(this.remotes.size + 1);
    return r;
  }

  removeRemote(id) {
    const r = this.remotes.get(id);
    if (!r) return;
    this.scene.remove(r.mesh);
    r.mesh.material.dispose();
    r.label.material.map.dispose();
    r.label.material.dispose();
    this.remotes.delete(id);
    this.onCount(this.remotes.size + 1);
  }

  send(data) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(data);
  }

  /** 把本地状态发上去（按 tick 限频） */
  sendState(pos, yaw, riding, swimming, wheelie) {
    const now = performance.now();
    if (now - this._lastSend < 1000 / this.tick - 2) return;
    this._lastSend = now;
    const buf = new ArrayBuffer(18);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x03);
    dv.setFloat32(1, pos.x, true);
    dv.setFloat32(5, pos.y, true);
    dv.setFloat32(9, pos.z, true);
    dv.setFloat32(13, yaw, true);
    dv.setUint8(17, (riding ? FLAG_RIDING : 0) | (swimming ? FLAG_SWIM : 0) | (wheelie ? FLAG_WHEELIE : 0));
    this.send(buf);
  }

  chat(text) {
    this.send(JSON.stringify({ t: 'chat', text }));
  }

  /** 每帧插值：渲染 110ms 之前的状态，看起来才顺 */
  update() {
    const now = performance.now();
    const DELAY = 110;
    for (const r of this.remotes.values()) {
      if (!r.buf.length) continue;
      const target = now - DELAY;
      let a = r.buf[0], b = r.buf[r.buf.length - 1];
      for (let i = 0; i < r.buf.length - 1; i++) {
        if (r.buf[i].t <= target && r.buf[i + 1].t >= target) { a = r.buf[i]; b = r.buf[i + 1]; break; }
      }
      const span = b.t - a.t;
      const k = span > 0 ? Math.max(0, Math.min(1, (target - a.t) / span)) : 1;

      const x = a.x + (b.x - a.x) * k;
      const y = a.y + (b.y - a.y) * k;
      const z = a.z + (b.z - a.z) * k;
      let dy = b.yaw - a.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      const yaw = a.yaw + dy * k;

      r.mesh.position.set(x, y, z);
      r.mesh.rotation.y = yaw;
      // 骑车的人略微离地，和本地一致
      r.mesh.position.y = y + (r.flags & FLAG_RIDING ? 0.24 : 0);
      if (r.flags & FLAG_SWIM) {
        r.mesh.rotation.x = -1.15;
        r.mesh.position.y = y - 0.52;
      } else {
        r.mesh.rotation.x = 0;
      }
      r.lastSeen = now;
    }
  }

  dispose() {
    for (const id of [...this.remotes.keys()]) this.removeRemote(id);
    this.geo.dispose();
    if (this.ws) { try { this.ws.close(); } catch (e) { /* 忽略 */ } }
  }
}

export { FLAG_RIDING, FLAG_SWIM, FLAG_WHEELIE };