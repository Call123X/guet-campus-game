// 校园摆渡车：按实拍图做的开放式观光车 + 站点环线 + 时刻表
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

/* ------------------------------------------------------------ 车模 */
function tint(g, hex) {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function rbox(w, h, d, r, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  let g = new RoundedBoxGeometry(w, h, d, 1, r);
  g = mergeVertices(g);
  g.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  ));
  return tint(g, hex);
}

/* ------------------------------------------------------- 贴图（校名） */
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const CN = '"PingFang SC", "Microsoft YaHei", "Heiti SC", sans-serif';

/** 学校给的标准横向 logo（透明底，蓝字） */
let _logoTex = null;
function logoTex() {
  if (_logoTex) return _logoTex;
  const t = new THREE.TextureLoader().load('./assets/tex/guet-logo.webp', tex => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
  });
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  _logoTex = t;
  return t;
}

/** 侧面垂下的蓝色条幅（图里那句提示） */
function bannerTex() {
  return canvasTex(160, 640, (g, w, h) => {
    g.fillStyle = '#1d4f9c';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffffff';
    g.font = `700 54px ${CN}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const lines = '车辆未靠边停稳请勿上下车';
    for (let i = 0; i < lines.length; i++) {
      g.fillText(lines[i], w / 2, 40 + i * 54);
    }
  });
}

export function buildShuttleMesh() {
  const white = '#f4f4f0';
  const dark = '#25282b';
  const grey = '#8d9194';
  const seat = '#6f7477';
  const P = [];

  const L = 4.6, W = 1.52;

  // 底盘 + 地板（白色车身板下缘收进去一点）
  P.push(rbox(W - 0.06, 0.26, L - 0.1, 0.10, '#e9e8e2', 0, 0.44, 0));
  P.push(rbox(W - 0.10, 0.10, L - 0.24, 0.04, '#cfcdc6', 0, 0.60, 0));

  // 车头：三段折面拼出圆弧
  P.push(rbox(W - 0.06, 0.86, 0.30, 0.12, white, 0, 0.92, L / 2 - 0.12));
  P.push(rbox(W - 0.24, 0.80, 0.52, 0.16, white, 0, 0.94, L / 2 - 0.36, -0.06, 0, 0));
  // 前保险杠
  P.push(rbox(W - 0.02, 0.16, 0.20, 0.06, '#3a3d40', 0, 0.52, L / 2 - 0.02));

  // 圆形大灯 × 2 + 转向灯
  for (const x of [-0.48, 0.48]) {
    const lamp = new THREE.CylinderGeometry(0.11, 0.11, 0.06, 16);
    lamp.rotateX(Math.PI / 2);
    lamp.translate(x, 0.80, L / 2 - 0.05);
    P.push(tint(lamp, '#efece0'));
    const ring = new THREE.TorusGeometry(0.11, 0.015, 5, 16);
    ring.translate(x, 0.80, L / 2 - 0.03);
    P.push(tint(ring, grey));
    const turn = new THREE.CylinderGeometry(0.05, 0.05, 0.05, 10);
    turn.rotateX(Math.PI / 2);
    turn.translate(x * 1.3, 0.62, L / 2 - 0.06);
    P.push(tint(turn, '#e0a33a'));
  }

  // 车顶（前缘略前伸，做出檐口）
  P.push(rbox(W + 0.10, 0.11, L + 0.06, 0.05, white, 0, 2.06, 0.02));
  P.push(rbox(W - 0.06, 0.05, L - 0.10, 0.03, '#d9d7d0', 0, 1.99, 0.02));

  // 立柱
  for (const x of [-W / 2 + 0.03, W / 2 - 0.03]) {
    for (const z of [-L / 2 + 0.10, -0.55, 0.75, L / 2 - 0.30]) {
      P.push(rbox(0.055, 1.36, 0.055, 0.02, grey, x, 1.40, z));
    }
    // 侧裙
    P.push(rbox(0.05, 0.44, L - 0.55, 0.03, white, x, 0.86, 0.05));
    // 腰部装饰条
    P.push(rbox(0.035, 0.05, L - 0.6, 0.02, '#dfe3e6', x * 1.02, 1.06, 0.05));
  }

  // 车尾：白色背板 + 尾灯
  P.push(rbox(W - 0.04, 1.10, 0.10, 0.04, white, 0, 1.30, -L / 2 + 0.02));
  for (const x of [-0.52, 0.52]) {
    P.push(rbox(0.14, 0.30, 0.05, 0.02, '#c0392b', x, 0.92, -L / 2 - 0.02));
  }

  // 座椅：5 排 × 2
  for (let i = 0; i < 5; i++) {
    const z = 1.20 - i * 0.80;
    for (const x of [-0.38, 0.38]) {
      P.push(rbox(0.50, 0.10, 0.44, 0.04, seat, x, 0.88, z));
      P.push(rbox(0.50, 0.44, 0.09, 0.04, seat, x, 1.14, z - 0.20, -0.10, 0, 0));
      // 靠背上的头枕
      P.push(rbox(0.26, 0.12, 0.07, 0.03, seat, x, 1.38, z - 0.20));
      // 扶手
      for (const sx of [-0.22, 0.22]) {
        P.push(rbox(0.04, 0.05, 0.30, 0.015, '#5c6164', x + sx, 1.12, z - 0.02));
      }
    }
  }
  // 驾驶位
  P.push(rbox(0.46, 0.10, 0.42, 0.04, seat, 0, 0.88, 1.66));
  P.push(rbox(0.46, 0.48, 0.09, 0.04, seat, 0, 1.16, 1.48, -0.12, 0, 0));
  P.push(rbox(0.26, 0.12, 0.07, 0.03, seat, 0, 1.40, 1.48));

  // 轮子（小轮，白圈）
  for (const x of [-W / 2 - 0.01, W / 2 + 0.01]) {
    for (const z of [1.35, -1.30]) {
      const tyre = new THREE.CylinderGeometry(0.28, 0.28, 0.17, 18);
      tyre.rotateZ(Math.PI / 2);
      tyre.translate(x, 0.28, z);
      P.push(tint(tyre, '#23262a'));
      const hub = new THREE.CylinderGeometry(0.13, 0.13, 0.18, 14);
      hub.rotateZ(Math.PI / 2);
      hub.translate(x, 0.28, z);
      P.push(tint(hub, '#d8d8d2'));
    }
  }

  const mesh = new THREE.Mesh(
    mergeGeometries(P.map(p => (p.index ? p : mergeVertices(p))), false),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15 })
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const group = new THREE.Group();
  group.name = 'shuttle';
  group.add(mesh);

  // 前风挡（略微后倾，分三块做出弧度）
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#b9ccd6', roughness: 0.1, metalness: 0.04, transparent: true, opacity: 0.40,
    clearcoat: 0.9, clearcoatRoughness: 0.08,
  });
  const shield = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.18, 0.82), glassMat);
  shield.position.set(0, 1.62, L / 2 - 0.30);
  shield.rotation.x = -0.20;
  group.add(shield);

  // 校徽 / 校名贴图（442×72，比例 6.14:1）
  const logo = logoTex();
  const logoMat = new THREE.MeshStandardMaterial({
    map: logo, transparent: true, roughness: 0.68, metalness: 0,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  });

  // 前风挡上沿：一条白底，再压 logo
  const band = new THREE.Mesh(
    new THREE.PlaneGeometry(W - 0.14, 0.30),
    new THREE.MeshStandardMaterial({ color: 0xf7f7f4, roughness: 0.8 })
  );
  band.position.set(0, 1.99, L / 2 - 0.255);
  band.rotation.x = -0.16;
  group.add(band);

  const frontLogo = new THREE.Mesh(new THREE.PlaneGeometry(1.26, 1.26 * 72 / 442), logoMat);
  frontLogo.position.set(0, 1.99, L / 2 - 0.245);
  frontLogo.rotation.x = -0.16;
  group.add(frontLogo);

  // 车尾横向校名
  const rear = new THREE.Mesh(new THREE.PlaneGeometry(1.36, 1.36 * 72 / 442), logoMat);
  rear.position.set(0, 1.30, -L / 2 - 0.06);
  rear.rotation.y = Math.PI;
  group.add(rear);

  // 两侧垂下的蓝色提示条
  const bTex = bannerTex();
  for (const x of [-W / 2 - 0.02, W / 2 + 0.02]) {
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(0.20, 0.80),
      new THREE.MeshStandardMaterial({ map: bTex, roughness: 0.85, side: THREE.DoubleSide })
    );
    banner.position.set(x, 1.52, L / 2 - 0.62);
    banner.rotation.y = x > 0 ? 0 : Math.PI;
    group.add(banner);
  }

  // 方向盘
  const wheelSteer = new THREE.Mesh(
    new THREE.TorusGeometry(0.16, 0.022, 6, 16),
    new THREE.MeshStandardMaterial({ color: '#26292c', roughness: 0.7 })
  );
  wheelSteer.position.set(0, 1.24, 1.82);
  wheelSteer.rotation.x = -0.5;
  group.add(wheelSteer);

  return group;
}

/* ------------------------------------------------------------ 路网 */
const DRIVABLE = new Set(['residential', 'unclassified', 'service', 'tertiary', 'secondary', 'pedestrian']);

function buildRoadGraph(roads) {
  const nodes = [];
  const grid = new Map();
  const CELL = 16;
  const key = (x, z) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;

  function nearest(x, z, maxD) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    // 搜索半径按 maxD 展开（建图时 maxD=3 只查一圈，站点吸附时可能几十米）
    const steps = Math.max(1, Math.ceil(maxD / CELL));
    let best = -1, bd = maxD * maxD;
    for (let i = -steps; i <= steps; i++) {
      for (let j = -steps; j <= steps; j++) {
        const arr = grid.get(`${cx + i},${cz + j}`);
        if (!arr) continue;
        for (const id of arr) {
          const n = nodes[id];
          const d = (n.x - x) ** 2 + (n.z - z) ** 2;
          if (d < bd) { bd = d; best = id; }
        }
      }
    }
    return best;
  }

  function add(x, z) {
    const id = nodes.length;
    nodes.push({ x, z, e: [] });
    const k = key(x, z);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(id);
    return id;
  }

  for (const r of roads) {
    if (!DRIVABLE.has(r.k) || r.k === 'river') continue;
    let prev = -1;
    for (const [x, z] of r.p) {
      let id = nearest(x, z, 3.0);
      if (id < 0) id = add(x, z);
      if (prev >= 0 && prev !== id) {
        const d = Math.hypot(nodes[prev].x - nodes[id].x, nodes[prev].z - nodes[id].z);
        if (d > 0.01 && d < 80) {
          nodes[prev].e.push([id, d]);
          nodes[id].e.push([prev, d]);
        }
      }
      prev = id;
    }
  }

  // 路口：相邻格子 12m 内的点连起来
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const cx = Math.floor(n.x / CELL), cz = Math.floor(n.z / CELL);
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const arr = grid.get(`${cx + a},${cz + b}`);
        if (!arr) continue;
        for (const j of arr) {
          if (j <= i) continue;
          const m = nodes[j];
          const d = Math.hypot(n.x - m.x, n.z - m.z);
          if (d > 0.01 && d <= 22) {
            n.e.push([j, d]);
            m.e.push([i, d]);
          }
        }
      }
    }
  }
  return { nodes, nearest };
}

function dijkstra(nodes, start, goal) {
  const N = nodes.length;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  dist[start] = 0;
  // 简单二叉堆
  const heap = [[0, start]];
  const push = (d, i) => {
    heap.push([d, i]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        let c = k * 2 + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[k][0] <= heap[c][0]) break;
        [heap[k], heap[c]] = [heap[c], heap[k]];
        k = c;
      }
    }
    return top;
  };

  while (heap.length) {
    const [d, u] = pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === goal) break;
    for (const [v, w] of nodes[u].e) {
      if (dist[v] > d + w) {
        dist[v] = d + w;
        prev[v] = u;
        push(dist[v], v);
      }
    }
  }
  if (!isFinite(dist[goal])) return null;
  const path = [];
  for (let u = goal; u >= 0; u = prev[u]) path.push(u);
  return path.reverse();
}

/* ------------------------------------------------------------ 线路 */
// 站点顺序按用户给的：西门 → 琼先楼 → 敦行楼 → 衍道楼 → 宣德堂 → 图书馆 → 报国楼 → 食堂 → 体育馆
// OSM 里只有图书馆 / 食堂 / 体育馆有坐标，其余按路程均分落在它们之间的路上
const ANCHORS = [
  { name: '西门', x: -860, z: 40 },
  { name: '琼先楼' },
  { name: '敦行楼' },
  { name: '衍道楼' },
  { name: '宣德堂' },
  { name: '图书馆', x: 240, z: 407 },
  { name: '报国楼' },
  { name: '食堂', x: 63, z: -526 },
  { name: '体育馆', x: -321, z: -425 },
];

export function buildRoute(data) {
  const graph = buildRoadGraph(data.roads);
  const { nodes, nearest } = graph;
  if (!nodes.length) return null;

  const comp = mainComponent(nodes);
  const snapMain = (x, z) => {
    let best = comp[0], bd = Infinity;
    for (const id of comp) {
      const n = nodes[id];
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  };

  const known = ANCHORS.filter(a => a.x !== undefined);
  const ids = known.map(a => snapMain(a.x, a.z));

  // 已知站之间用最短路连起来
  const pathIds = [ids[0]];
  const knownS = [0];
  let acc = 0;
  for (let i = 0; i < ids.length - 1; i++) {
    const seg = dijkstra(nodes, ids[i], ids[i + 1]);
    if (!seg) return null;
    const start = seg[0] === pathIds[pathIds.length - 1] ? 1 : 0;
    for (let k = start; k < seg.length; k++) {
      const n = nodes[seg[k]];
      const last = nodes[pathIds[pathIds.length - 1]];
      acc += Math.hypot(n.x - last.x, n.z - last.z);
      pathIds.push(seg[k]);
    }
    knownS.push(acc);
  }
  const total = acc;

  const pts = pathIds.map(id => ({ x: nodes[id].x, z: nodes[id].z }));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }

  const at = (s) => {
    let k = 1;
    while (k < cum.length - 1 && cum[k] < s) k++;
    return { x: pts[k].x, z: pts[k].z };
  };

  // 未知站：在前后两个已知站之间按顺序均分
  const stops = [];
  const knownSMap = {};
  known.forEach((k, i) => { knownSMap[k.name] = knownS[i]; });

  for (let i = 0; i < ANCHORS.length; i++) {
    const a = ANCHORS[i];
    if (a.x !== undefined) {
      const s = knownSMap[a.name];
      const p = at(s);
      stops.push({ name: a.name, s, x: p.x, z: p.z });
      continue;
    }
    // 找前后已知站
    let pi = i - 1;
    while (pi >= 0 && ANCHORS[pi].x === undefined) pi--;
    let ni = i + 1;
    while (ni < ANCHORS.length && ANCHORS[ni].x === undefined) ni++;
    const s0 = knownSMap[ANCHORS[pi].name];
    const s1 = knownSMap[ANCHORS[ni].name];
    const between = ANCHORS.slice(pi + 1, ni);
    const order = between.indexOf(a) + 1;
    const s = s0 + (s1 - s0) * (order / (between.length + 1));
    const p = at(s);
    stops.push({ name: a.name, s, x: p.x, z: p.z });
  }
  stops.sort((a, b) => a.s - b.s);

  return { pts, cum, total, stops };
}

// 找最大的连通分量：校门口可能是一段孤立的路，站点要吸到能开过去的那张网上
function mainComponent(nodes) {
  const seen = new Int32Array(nodes.length).fill(-1);
  let best = [];
  for (let i = 0; i < nodes.length; i++) {
    if (seen[i] >= 0) continue;
    const stack = [i];
    seen[i] = i;
    const comp = [];
    while (stack.length) {
      const u = stack.pop();
      comp.push(u);
      for (const [v] of nodes[u].e) if (seen[v] < 0) { seen[v] = i; stack.push(v); }
    }
    if (comp.length > best.length) best = comp;
  }
  return best;
}

export const __debug = { buildRoadGraph, dijkstra, mainComponent };

/* ------------------------------------------------------------ 摆渡车 */
const SPEED = 5.2;          // m/s
const DWELL = 12;           // 每站停 12 秒

export class Shuttle {
  constructor(scene, route, index = 0, count = 1) {
    this.route = route;
    this.index = index;
    this.count = count;
    this.group = buildShuttleMesh();
    scene.add(this.group);
    // 多辆车均匀铺在环线上，发车间隔 = 一圈时间 / 车数
    this.s = (route.total * index) / Math.max(1, count);
    this.dir = 1;
    this.stopIdx = 1;
    this.dwell = 0;
    this.active = false;
    this.message = '';
    this.yaw = 0;
    this.lastNow = null;
    this.forceActive = false;
    this.speedScale = 1;
    // 起始位置对准最近的站点
    let bi = 0, bd = Infinity;
    for (let i = 0; i < route.stops.length; i++) {
      const d = Math.abs(route.stops[i].s - this.s);
      if (d < bd) { bd = d; bi = i; }
    }
    this.s = route.stops[bi].s;
    this.stopIdx = Math.min(route.stops.length - 1, bi + 1);
    this.update(0, new Date());
  }

  inService(now) {
    if (this.forceActive) return true;   // B 键：值班模式，随时可以试车
    const day = now.getDay();
    if (day === 0 || day === 6) return false;
    const m = now.getHours() * 60 + now.getMinutes();
    return m >= 11 * 60 + 30 && m <= 13 * 60;
  }

  sampleAt(s) {
    const { pts, cum } = this.route;
    let k = 1;
    while (k < cum.length - 1 && cum[k] < s) k++;
    const t = (s - cum[k - 1]) / Math.max(1e-6, cum[k] - cum[k - 1]);
    const a = pts[k - 1], b = pts[k];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dx: b.x - a.x, dz: b.z - a.z };
  }

  update(dt, now) {
    const on = this.inService(now);
    this.active = on;
    const { stops, total } = this.route;

    if (!on) {
      // 收车：全部停回西门口，按车号横着排开，别叠在一起
      const p = this.sampleAt(0);
      const yaw0 = Math.atan2(p.dx || 0.0001, p.dz || 1);
      const off = (this.index - (this.count - 1) / 2) * 2.4;
      this.group.position.set(p.x + Math.cos(yaw0) * off, 0, p.z - Math.sin(yaw0) * off);
      this.group.rotation.y = yaw0;
      this.message = '今日已收车（周一至周五 11:30-13:00）';
      this.dwell = 0;
      return;   // 保留各自的 s，开班时接着跑
    }

    if (this.dwell > 0) {
      this.dwell -= dt;
      this.message = `停靠 ${stops[Math.max(0, Math.min(stops.length - 1, this.stopIdx - this.dir))].name}`;
      // 停靠时也要把车摆到站点上（外部改过 s 之后尤其需要）
      const pp = this.sampleAt(this.s);
      this.group.position.set(pp.x, 0, pp.z);
      this.group.rotation.y = Math.atan2((pp.dx || 0.0001) * this.dir, (pp.dz || 1) * this.dir);
      this.yaw = this.group.rotation.y;
      return;
    }

    const target = stops[this.stopIdx];
    // 跟车太近就减速，避免五辆车挤成一串
    this.s += SPEED * this.speedScale * dt * this.dir;

    const arrived = this.dir > 0 ? this.s >= target.s : this.s <= target.s;
    if (arrived) {
      this.s = target.s;
      this.dwell = DWELL;
      const nxt = this.stopIdx + this.dir;
      if (nxt < 0 || nxt >= stops.length) this.dir *= -1;
      this.stopIdx = Math.max(0, Math.min(stops.length - 1, this.stopIdx + this.dir));
    }
    this.s = Math.max(0, Math.min(total, this.s));

    const p = this.sampleAt(this.s);
    const yaw = Math.atan2(p.dx * this.dir, p.dz * this.dir);
    let d = yaw - this.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    this.yaw += d * Math.min(1, 5 * dt);
    this.group.position.set(p.x, 0, p.z);
    this.group.rotation.y = this.yaw;
    this.message = `下一站 ${stops[this.stopIdx].name}`;
  }

  distanceTo(x, z) {
    return Math.hypot(this.group.position.x - x, this.group.position.z - z);
  }
}
