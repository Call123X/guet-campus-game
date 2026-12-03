// 把 data/campus.json 变成 Three.js 场景
// 所有几何按材质合并成少量 Mesh，保证 177 栋楼也只占十几个 draw call
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { vehicleGeometry, vehicleMaterial } from './vehicles.js';

const WHITE = new THREE.Color(0xffffff);

// 固定种子：每次刷新树的形态、树和车的摆放都一样，方便截图比对
let _seed = 20241127;
function rnd() {
  _seed = (_seed * 1664525 + 1013904223) % 4294967296;
  return _seed / 4294967296;
}
const V2 = (x, z) => new THREE.Vector2(x, z);

/** 克隆一份贴图并设成 N 米一格（几何的 UV 单位是米） */
function tiled(tex, meters) {
  const t = tex.clone();
  t.needsUpdate = true;
  t.repeat.set(1 / meters, 1 / meters);
  return t;
}

/* ------------------------------------------------------- 几何累积器 */
class GeoBuilder {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; }
  vert(x, y, z, nx, ny, nz, u, v, col) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.u.push(u, v);
    this.c.push(col.r, col.g, col.b);
  }
  tri(a, b, c, ua, ub, uc, col, nrm) {
    const [nx, ny, nz] = nrm;
    this.vert(a[0], a[1], a[2], nx, ny, nz, ua[0], ua[1], col);
    this.vert(b[0], b[1], b[2], nx, ny, nz, ub[0], ub[1], col);
    this.vert(c[0], c[1], c[2], nx, ny, nz, uc[0], uc[1], col);
  }
  build() {
    if (!this.p.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere();
    return g;
  }
}

export function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
}

// 多边形铺到固定高度（UV 用世界坐标，单位米）
function addFlatPoly(b, pts, y, col, uvScale) {
  const contour = pts.map(([x, z]) => V2(x, z));
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { return; }
  for (const t of tris) {
    let a = contour[t[0]], bb = contour[t[1]], c = contour[t[2]];
    const ax = a.x, az = a.y, bx = bb.x, bz = bb.y, cx = c.x, cz = c.y;
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (cross > 0) { const tmp = bb; bb = c; c = tmp; }
    b.tri([ax, y, az], [bb.x, y, bb.y], [c.x, y, c.y],
      [ax * uvScale, az * uvScale], [bb.x * uvScale, bb.y * uvScale], [c.x * uvScale, c.y * uvScale],
      col, [0, 1, 0]);
  }
}

/* ------------------------------------------------------------ 道路 */
function ribbonQuads(pts, w) {
  const n = pts.length;
  if (n < 2) return [];
  const dirs = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
    const L = Math.hypot(dx, dz) || 1;
    dirs.push([-dz / L, dx / L, L]);
  }
  const half = w / 2;
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    let nx, nz;
    if (i === 0) { nx = dirs[0][0]; nz = dirs[0][1]; }
    else if (i === n - 1) { nx = dirs[n - 2][0]; nz = dirs[n - 2][1]; }
    else {
      nx = (dirs[i - 1][0] + dirs[i][0]) / 2;
      nz = (dirs[i - 1][1] + dirs[i][1]) / 2;
      const m = Math.hypot(nx, nz) || 1;
      nx /= m; nz /= m;
      const dot = nx * dirs[i][0] + nz * dirs[i][1];
      const k = 1 / Math.max(0.45, Math.abs(dot));
      nx *= k; nz *= k;
    }
    L.push([pts[i][0] + nx * half, pts[i][1] + nz * half]);
    R.push([pts[i][0] - nx * half, pts[i][1] - nz * half]);
  }
  const quads = [];
  for (let i = 0; i < n - 1; i++) quads.push([L[i], R[i], R[i + 1], L[i + 1]]);
  return quads;
}

// 沿折线每 9m 画一段 3.6m 的车道虚线
function addDashes(b, pts0, y, col) {
  const pts = resample(pts0, 7);
  let carry = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x1, z1] = pts[i], [x2, z2] = pts[i + 1];
    const dx = x2 - x1, dz = z2 - z1;
    const L = Math.hypot(dx, dz);
    if (L < 1e-3) continue;
    const ux = dx / L, uz = dz / L;
    const nx = -uz, nz = ux;
    let d = -carry;
    while (d < L) {
      const s = Math.max(0, d);
      const e = Math.min(L, d + 3.6);
      if (e - s > 0.8) {
        const hw = 0.1;
        const sx = x1 + ux * s, sz = z1 + uz * s;
        const ex = x1 + ux * e, ez = z1 + uz * e;
        const A = [sx + nx * hw, y, sz + nz * hw];
        const B = [sx - nx * hw, y, sz - nz * hw];
        const C = [ex - nx * hw, y, ez - nz * hw];
        const D = [ex + nx * hw, y, ez + nz * hw];
        b.tri(A, D, C, [0, 0], [0, 1], [1, 1], col, [0, 1, 0]);
        b.tri(A, C, B, [0, 0], [1, 1], [1, 0], col, [0, 1, 0]);
      }
      d += 9;
    }
    carry = (carry + L) % 9;
  }
}

// 位置哈希，让同一块路面有深浅不一的斑驳，打破贴图平铺的重复感
function hash2(x, z) {
  const n = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return n - Math.floor(n);
}

/** 车道明暗：两条车辙压暗、中间略干净、再叠大尺度斑驳和细颗粒 */
function roadShade(lat, x, z, strength = 1) {
  const a = Math.abs(lat);
  const rut = Math.exp(-Math.pow((a - 0.45) / 0.17, 2)) * 0.17;
  const mid = Math.exp(-Math.pow(lat / 0.18, 2)) * 0.03;
  const blotch = (hash2(Math.floor(x / 7), Math.floor(z / 7)) - 0.5) * 0.17;
  const grain = (hash2(x * 3.1, z * 3.1) - 0.5) * 0.07;
  return Math.max(0.55, Math.min(1.18, 1 - (rut + mid) * strength + (blotch + grain) * strength));
}

/** 折线按最大间距重采样：路带太长的话，中间会横跨山头切进地形里 */
function resample(pts, maxLen = 7) {
  if (pts.length < 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / maxLen));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function addRibbon(b, pts0, w, y, col, uvScale, shade, skip, step = 4) {
  // step 越小，带状面越贴合地形起伏（人行道要 1.5m，否则跨坡会悬空）
  const pts = resample(pts0, step);
  const quads = ribbonQuads(pts, w);
  for (const q of quads) {
    const [a, bb, c, d] = q;
    if (skip && skip((a[0] + c[0]) / 2, (a[1] + c[1]) / 2)) continue;
    // a、d 在左侧（+法向），bb、c 在右侧
    const ca = shade ? col.clone().multiplyScalar(roadShade(1, a[0], a[1])) : col;
    const cb = shade ? col.clone().multiplyScalar(roadShade(-1, bb[0], bb[1])) : col;
    b.tri([a[0], y, a[1]], [d[0], y, d[1]], [c[0], y, c[1]],
      [a[0] * uvScale, a[1] * uvScale], [d[0] * uvScale, d[1] * uvScale], [c[0] * uvScale, c[1] * uvScale],
      ca, [0, 1, 0]);
    b.tri([a[0], y, a[1]], [c[0], y, c[1]], [bb[0], y, bb[1]],
      [a[0] * uvScale, a[1] * uvScale], [c[0] * uvScale, c[1] * uvScale], [bb[0] * uvScale, bb[1] * uvScale],
      ca, [0, 1, 0]);
  }
}

/** 把折线整体沿法向平移，用来铺两侧人行道 */
function offsetPolyline(pts0, dist) {
  const pts = resample(pts0, 7);
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    let nx = 0, nz = 0;
    if (i === 0) {
      const dx = pts[1][0] - pts[0][0], dz = pts[1][1] - pts[0][1];
      const L = Math.hypot(dx, dz) || 1; nx = -dz / L; nz = dx / L;
    } else if (i === n - 1) {
      const dx = pts[n - 1][0] - pts[n - 2][0], dz = pts[n - 1][1] - pts[n - 2][1];
      const L = Math.hypot(dx, dz) || 1; nx = -dz / L; nz = dx / L;
    } else {
      const d1x = pts[i][0] - pts[i - 1][0], d1z = pts[i][1] - pts[i - 1][1];
      const d2x = pts[i + 1][0] - pts[i][0], d2z = pts[i + 1][1] - pts[i][1];
      const l1 = Math.hypot(d1x, d1z) || 1, l2 = Math.hypot(d2x, d2z) || 1;
      nx = (-d1z / l1 + -d2z / l2) / 2;
      nz = (d1x / l1 + d2x / l2) / 2;
      const m = Math.hypot(nx, nz) || 1;
      nx /= m; nz /= m;
    }
    out.push([pts[i][0] + nx * dist, pts[i][1] + nz * dist]);
  }
  return out;
}

/** 折线两侧的边线点，给路缘石用 */
function ribbonEdges(pts, w) {
  const quads = ribbonQuads(pts, w);
  const L = [], R = [];
  for (const q of quads) {
    if (!L.length) { L.push(q[0]); R.push(q[1]); }
    L.push(q[3]);
    R.push(q[2]);
  }
  return { L, R };
}

/** 立体花圃边框：沿多边形四周拉出 0.24m 高的土石花池墙 */
function addFlowerbedWalls(b, pts, baseY, height, col) {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], c = pts[(i + 1) % pts.length];
    const dx = c[0] - a[0], dz = c[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    b.tri([a[0], baseY, a[1]], [c[0], baseY, c[1]], [c[0], baseY + height, c[1]],
      [0, 0], [len / 3, 0], [len / 3, height], col, [nx, 0, nz]);
    b.tri([a[0], baseY, a[1]], [c[0], baseY + height, c[1]], [a[0], baseY + height, a[1]],
      [0, 0], [len / 3, height], [0, height], col, [nx, 0, nz]);
  }
}

/** 路缘石：沿边线拉一堵竖墙，人行道才看得出比路面高 */
function addCurb(b, pts0, w, y0, y1, col, uvScale, skip = null) {
  const pts = resample(pts0, 7);
  const { L, R } = ribbonEdges(pts, w);
  for (const [edge, sign] of [[L, 1], [R, -1]]) {
    for (let i = 0; i < edge.length - 1; i++) {
      const a = edge[i], c = edge[i + 1];
      if (skip && skip((a[0] + c[0]) / 2, (a[1] + c[1]) / 2)) continue;
      const dx = c[0] - a[0], dz = c[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const nx = (-dz / len) * sign, nz = (dx / len) * sign;
      const u0 = a[0] * uvScale, u1 = c[0] * uvScale;
      const t0 = a[1] * uvScale, t1 = c[1] * uvScale;
      b.tri([a[0], y1, a[1]], [c[0], y1, c[1]], [c[0], y0, c[1]],
        [u0, t0], [u1, t1], [u1, t1 + 0.4], col, [nx, 0, nz]);
      b.tri([a[0], y1, a[1]], [c[0], y0, c[1]], [a[0], y0, a[1]],
        [u0, t0], [u1, t1 + 0.4], [u0, t0 + 0.4], col, [nx, 0, nz]);
    }
  }
}

/** 台阶：一级一级的实体，踩上去高度真的会变 */
function addSteps(b, pts0, w, col, uvScale) {
  const pts = resample(pts0, 7);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const total = cum[cum.length - 1];
  if (total < 1) return;
  const RISER = 0.12, TREAD = 0.34;
  const n = Math.min(6, Math.floor(total / TREAD));   // 校园里都是短台阶，别做成大楼梯
  if (n < 2) return;
  const stepLen = total / n;
  const halfW = w / 2;

  const at = (s) => {
    s = Math.max(0, Math.min(total, s));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    const a = pts[i - 1], c = pts[i];
    const dx = c[0] - a[0], dz = c[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    return { x: a[0] + dx * t, z: a[1] + dz * t, nx: -dz / L, nz: dx / L };
  };

  const edgeCol = col.clone().multiplyScalar(0.86);
  for (let k = 0; k < n; k++) {
    const p0 = at(k * stepLen), p1 = at((k + 1) * stepLen);
    const yTop = 0.22 + (k + 1) * RISER;
    const yBot = 0.22 + k * RISER;
    const L0 = [p0.x + p0.nx * halfW, p0.z + p0.nz * halfW];
    const R0 = [p0.x - p0.nx * halfW, p0.z - p0.nz * halfW];
    const L1 = [p1.x + p1.nx * halfW, p1.z + p1.nz * halfW];
    const R1 = [p1.x - p1.nx * halfW, p1.z - p1.nz * halfW];
    const uv = (p) => [p[0] * uvScale, p[1] * uvScale];
    // 踏面
    b.tri([L0[0], yTop, L0[1]], [R1[0], yTop, R1[1]], [L1[0], yTop, L1[1]],
      uv(L0), uv(R1), uv(L1), col, [0, 1, 0]);
    b.tri([L0[0], yTop, L0[1]], [R0[0], yTop, R0[1]], [R1[0], yTop, R1[1]],
      uv(L0), uv(R0), uv(R1), col, [0, 1, 0]);
    // 踢面，朝向来路
    const nx = -p0.nz, nz = p0.nx;
    b.tri([L0[0], yTop, L0[1]], [R0[0], yTop, R0[1]], [R0[0], yBot, R0[1]],
      uv(L0), uv(R0), uv(R0), edgeCol, [nx * 0 + nz * 0, 0, 0].map((v, i) => i === 0 ? nz : i === 1 ? 0 : -nx));
    b.tri([L0[0], yTop, L0[1]], [R0[0], yBot, R0[1]], [L0[0], yBot, L0[1]],
      uv(L0), uv(R0), uv(L0), edgeCol, [nz, 0, -nx]);
  }
}

/* -------------------------------------------------------- 店招图集 */
const SIGN_COLS = 2, SIGN_ROWS = 10;

function signAtlasUV(i) {
  const col = i % SIGN_COLS, row = Math.floor(i / SIGN_COLS);
  return [col / SIGN_COLS, 1 - (row + 1) / SIGN_ROWS, (col + 1) / SIGN_COLS, 1 - row / SIGN_ROWS];
}

function signAtlas(shops) {
  const CW = 1024, CH = 160, COLS = SIGN_COLS, ROWS = SIGN_ROWS;
  const c = document.createElement('canvas');
  c.width = CW * COLS;
  c.height = CH * ROWS;
  const g = c.getContext('2d');
  g.fillStyle = '#101010';
  g.fillRect(0, 0, c.width, c.height);
  const FONT = '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

  for (let i = 0; i < COLS * ROWS; i++) {
    const s = shops[i % Math.max(1, shops.length)];
    if (!s) continue;
    const x = (i % COLS) * CW, y = Math.floor(i / COLS) * CH;
    g.fillStyle = s.color;
    g.fillRect(x, y, CW, CH);
    // 顶部一条高光、底部一条压暗，像灯箱
    const gr = g.createLinearGradient(0, y, 0, y + CH);
    gr.addColorStop(0, 'rgba(255,255,255,0.22)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.02)');
    gr.addColorStop(1, 'rgba(0,0,0,0.18)');
    g.fillStyle = gr;
    g.fillRect(x, y, CW, CH);

    const r = parseInt(s.color.slice(1, 3), 16), gg = parseInt(s.color.slice(3, 5), 16), b = parseInt(s.color.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * gg + 0.114 * b) / 255;
    g.fillStyle = lum > 0.62 ? '#20242a' : '#ffffff';

    let fs = 92;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    do {
      g.font = `800 ${fs}px ${FONT}`;
      fs -= 6;
    } while (g.measureText(s.name).width > CW - 90 && fs > 30);
    g.fillText(s.name, x + CW / 2, y + CH / 2 + 4);

    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.lineWidth = 8;
    g.strokeRect(x + 4, y + 4, CW - 8, CH - 8);
  }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return {
    tex: t,
    uv: signAtlasUV,
  };
}


/* ---------------------------------------------------- 共享车辆 */
// 具体造型在 vehicles.js：青绿踏板车 / 黄色单车 / 灰红踏板车
export function createBikeMesh(type) {
  const mesh = new THREE.Mesh(vehicleGeometry(type), vehicleMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeBikes(spots, terrain) {
  const buckets = [[], [], []];
  for (let i = 0; i < spots.length; i++) {
    const t = spots[i].type | 0;
    (buckets[t] || buckets[0]).push(i);
  }
  const meshes = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0);

  for (let t = 0; t < 3; t++) {
    const idx = buckets[t];
    const geo = vehicleGeometry(t);
    const mesh = new THREE.InstancedMesh(geo, vehicleMaterial(), Math.max(1, idx.length));
    for (let n = 0; n < idx.length; n++) {
      const sp = spots[idx[n]];
      // 停在地形上；这些车都停在人行道边，人行道比地面高 0.22
      p.set(sp.x, (terrain ? terrain.sample(sp.x, sp.z) : 0) + 0.22, sp.z);
      q.setFromAxisAngle(up, sp.rot);
      m.compose(p, q, sc);
      mesh.setMatrixAt(n, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;      // 停着的车不投影，省一半开销
    mesh.receiveShadow = true;
    mesh.count = idx.length;
    meshes.push(mesh);
  }
  return meshes;
}


/* ---------------------------------------------------------- 远山 */
// 不用一个个圆锥拼，改成一张真正的高程网格：噪声起伏 + 若干"孤峰"隆起，
// 再按坡度和高度上色（山脚绿、陡壁露岩）。这样山脊是连续的，不会像摆件。
function thash(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = thash(xi, yi), b = thash(xi + 1, yi);
  const c = thash(xi, yi + 1), d = thash(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, y, oct = 4) {
  let amp = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += valueNoise(x * f, y * f) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2.07;
  }
  return sum / norm;
}

export function buildMountains() {
  const SIZE = 11000;          // 11km 见方
  const N = 168;               // 网格分辨率（约 65m 一格）
  const half = SIZE / 2;

  // 孤峰：绕校区一圈，越远越高
  const towers = [];
  const COUNT = 30;
  for (let i = 0; i < COUNT; i++) {
    const ang = (i / COUNT) * Math.PI * 2 + rnd() * 0.34;
    const dist = 1550 + rnd() * 2200;
    towers.push({
      x: Math.cos(ang) * dist,
      z: Math.sin(ang) * dist,
      r: 130 + rnd() * 190,
      h: 210 + rnd() * 260,
      ph: rnd() * 10,
    });
  }

  const H = new Float32Array((N + 1) * (N + 1));
  const hAt = (x, z) => {
    // 大尺度起伏
    let h = (fbm(x * 0.00028, z * 0.00028, 4) - 0.42) * 150;
    h += (fbm(x * 0.0011, z * 0.0011, 3) - 0.5) * 26;

    // 孤峰：中心是高台，边缘陡降
    for (const t of towers) {
      const dx = x - t.x, dz = z - t.z;
      const d = Math.sqrt(dx * dx + dz * dz) / t.r;
      if (d > 2.4) continue;
      const edge = Math.max(0, 1 - Math.pow(d, 3.2) * 0.55);
      const wob = 0.85 + 0.3 * fbm(x * 0.004 + t.ph, z * 0.004 + t.ph, 2);
      h += t.h * Math.pow(edge, 1.5) * wob;
    }

    // 校区周边压平，并且压到地面以下，免得和那块 12km 的大地面打架
    const dc = Math.hypot(x, z);
    if (dc < 2400) {
      const k = Math.max(0, Math.min(1, (dc - 1600) / 800));
      h = h * k * k - 6 * (1 - k);
    }
    return h;
  };

  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const x = -half + (i / N) * SIZE;
      const z = -half + (j / N) * SIZE;
      H[j * (N + 1) + i] = hAt(x, z);
    }
  }

  // 顶点色：坡度陡的地方是灰白岩壁，缓坡是植被绿，越高越淡
  const pos = [], col = [], idx = [];
  const cGreen = new THREE.Color('#4f6a42');
  const cGreen2 = new THREE.Color('#617c4e');
  const cRock = new THREE.Color('#9ba093');
  const cRock2 = new THREE.Color('#b8bbae');
  const c = new THREE.Color();

  const cellSize = SIZE / N;
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const x = -half + (i / N) * SIZE;
      const z = -half + (j / N) * SIZE;
      const h = H[j * (N + 1) + i];
      pos.push(x, h, z);

      const hx = H[j * (N + 1) + Math.min(N, i + 1)];
      const hz = H[Math.min(N, j + 1) * (N + 1) + i];
      const slope = Math.hypot(hx - h, hz - h) / cellSize;

      const n = fbm(x * 0.006, z * 0.006, 2);
      c.copy(cGreen).lerp(cGreen2, n);

      // 坡度越陡越像裸岩；海拔高的地方也偏灰
      const rockK = Math.min(1, Math.max(0, (slope - 0.55) / 0.9) + Math.max(0, (h - 230) / 260) * 0.6);
      c.lerp(cRock, Math.min(1, rockK));
      if (h > 300) c.lerp(cRock2, Math.min(0.55, (h - 300) / 300));

      // 低处压暗一点，显得有体量
      if (h < 40) c.multiplyScalar(0.82 + 0.18 * Math.max(0, h / 40));
      col.push(c.r, c.g, c.b);
    }
  }

  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i;
      const b = a + 1;
      const d = a + (N + 1);
      const e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.96, metalness: 0, flatShading: false,
  }));
  mesh.name = 'mountains';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * 把多边形整体向外扩 dist 米（斜接 miter）。
 * 用于给足球场外围铺一圈塑胶跑道。
 */
function outwardRing(pts, dist) {
  const n = pts.length;
  if (n < 3) return null;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sgn = area > 0 ? 1 : -1;   // 保证法向朝外

  // 每条边的外法向
  const N = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    N.push([sgn * (dz / L), sgn * (-dx / L)]);
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    const nPrev = N[(i - 1 + n) % n];
    const nCur = N[i];
    let nx = nPrev[0] + nCur[0], nz = nPrev[1] + nCur[1];
    const m = Math.hypot(nx, nz);
    if (m < 1e-6) {                    // 180° 回折，直接沿当前边法向外推
      out.push([pts[i][0] + nCur[0] * dist, pts[i][1] + nCur[1] * dist]);
      continue;
    }
    nx /= m; nz /= m;
    // 斜接长度 = dist / cos(夹角一半)，夹角太小时截断避免尖刺
    const cosHalf = Math.max(0.35, nx * nCur[0] + nz * nCur[1]);
    const k = dist / cosHalf;
    out.push([pts[i][0] + nx * k, pts[i][1] + nz * k]);
  }
  return out;
}

/* -------------------------------------------------- 湖心岛 */
/**
 * 水面数据里的 holes 是湖心岛。地形是 15m 一格的网格，
 * 直接抬地形会把 30 多米的岛拉成方块；所以按真实多边形单独建几何：
 * 平的草顶 + 一圈矮坡，形状和地图上完全一致。
 */
function buildIslands(data, matGrass) {
  const g = new THREE.Group();
  g.name = 'islands';
  const b = new GeoBuilder();
  const TOP = new THREE.Color('#ffffff');
  const BANK = new THREE.Color('#6b6046');
  const RISE = 0.55;      // 高出水面多少
  const SKIRT = 1.4;      // 坡脚伸到水面以下多少

  for (const w of data.water) {
    if (!Array.isArray(w.holes) || !w.holes.length) continue;
    if (w.level === undefined) continue;
    const y = w.level + RISE;

    for (const hole of w.holes) {
      if (!hole || hole.length < 3) continue;
      // 顶面
      const contour = hole.map(([x, z]) => V2(x, z));
      let tris = [];
      try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { continue; }
      for (const t of tris) {
        const A = [contour[t[0]].x, y, contour[t[0]].y];
        const B = [contour[t[1]].x, y, contour[t[1]].y];
        const C = [contour[t[2]].x, y, contour[t[2]].y];
        const cross = (B[0] - A[0]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[0] - A[0]);
        if (cross < 0) b.tri(A, B, C, [A[0] / 6, A[2] / 6], [B[0] / 6, B[2] / 6], [C[0] / 6, C[2] / 6], TOP, [0, 1, 0]);
        else b.tri(A, C, B, [A[0] / 6, A[2] / 6], [C[0] / 6, C[2] / 6], [B[0] / 6, B[2] / 6], TOP, [0, 1, 0]);
      }
      // 坡脚（一圈竖墙，向下伸到水面以下，藏住和湖底的缝）
      const n = hole.length;
      for (let i = 0; i < n; i++) {
        const p0 = hole[i], p1 = hole[(i + 1) % n];
        const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
        const L = Math.hypot(dx, dz) || 1;
        const nx = dz / L, nz = -dx / L;    // 朝外
        const A = [p0[0], y, p0[1]], B = [p1[0], y, p1[1]];
        const C = [p1[0], y - SKIRT, p1[1]], D = [p0[0], y - SKIRT, p0[1]];
        b.tri(A, B, C, [0, 0], [1, 0], [1, 1], BANK, [nx, 0, nz]);
        b.tri(A, C, D, [0, 0], [1, 1], [0, 1], BANK, [nx, 0, nz]);
      }
    }
  }

  const geo = b.build();
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, matGrass);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  g.add(mesh);
  return g;
}

/* -------------------------------------------------- 木栈道 */
/** 湖上的木栈道：木板面 + 栏杆立柱，高出水面 1.1m */
/** 木栈道：木板桥面 + 立柱 + 上下两道横杆 + 侧裙板 */
function buildBoardwalks(data, terrain) {
  const g = new THREE.Group();
  g.name = 'boardwalk';
  const decks = [];

  // 木板纹理：横向铺的板子，带木纹和板缝
  const plankCanvas = document.createElement('canvas');
  plankCanvas.width = 256; plankCanvas.height = 128;
  const pc = plankCanvas.getContext('2d');
  pc.fillStyle = '#b98a55';
  pc.fillRect(0, 0, 256, 128);
  for (let i = 0; i < 16; i++) {
    pc.fillStyle = i % 2 ? '#a97c48' : '#c1935e';
    pc.fillRect(0, (i * 8) % 128, 256, 5);
  }
  // 木纹细线
  pc.strokeStyle = 'rgba(90,60,30,0.25)';
  for (let i = 0; i < 90; i++) {
    pc.lineWidth = 0.6 + Math.random() * 1.2;
    pc.beginPath();
    const y = Math.random() * 128;
    pc.moveTo(0, y);
    pc.bezierCurveTo(64, y + (Math.random() * 4 - 2), 192, y + (Math.random() * 4 - 2), 256, y + (Math.random() * 4 - 2));
    pc.stroke();
  }
  const plankTex = new THREE.CanvasTexture(plankCanvas);
  plankTex.wrapS = plankTex.wrapT = THREE.RepeatWrapping;
  plankTex.colorSpace = THREE.SRGBColorSpace;

  const matDeck = new THREE.MeshStandardMaterial({ map: plankTex, roughness: 0.82, metalness: 0 });
  const matWood = new THREE.MeshStandardMaterial({ color: 0x8a6a41, roughness: 0.9, metalness: 0 });

  const DECK_W = 2.8;
  const half = DECK_W / 2;
  const POST_H = 0.95;

  for (const w of data.water) {
    if (!w.deck || w.level === undefined) continue;
    const pts = resample(w.deck, 2.0);
    if (pts.length < 2) continue;
    const y = w.level + 1.12;

    // ---- 桥面板：用 ribbonQuads 生成条带（自带 miter 斜接，和道路一样的算法，
    // ---- 转弯处自动闭合，不会缺角）。横向木板 UV 沿路展开。
    const db = new GeoBuilder();
    const quads = ribbonQuads(pts, DECK_W);
    const WHITE = new THREE.Color('#ffffff');
    const EDGE = new THREE.Color('#7c5c36');
    let dist = 0;
    for (const q of quads) {
      const [L0, R0, R1, L1] = q;
      const segLen = Math.hypot(L1[0] - L0[0], L1[1] - L0[1]);
      const A = [L0[0], y, L0[1]], B = [R0[0], y, R0[1]];
      const C = [L1[0], y, L1[1]], D = [R1[0], y, R1[1]];
      const v0 = dist / 0.42, v1 = (dist + segLen) / 0.42;
      // 与道路 addRibbon 完全一致的绕向：a=L0 在左，bb=R0 在右，d=L1,c=R1
      // 道路用 tri(a,d,c) + tri(a,c,bb)，即 (L0,L1,R1) + (L0,R1,R0)，正面朝上
      db.tri(A, C, D, [0.5, v0], [0.5, v1], [0.5, v1], WHITE, [0, 1, 0]);   // L0,L1,R1
      db.tri(A, D, B, [0.5, v0], [0.5, v1], [0.5, v0], WHITE, [0, 1, 0]);   // L0,R1,R0
      // 侧裙板：沿左右边线的竖向条带
      const SK = 0.28;
      const side = (P0, P1, sgn) => {
        const dx = P1[0] - P0[0], dz = P1[1] - P0[1];
        const L = Math.hypot(dx, dz) || 1;
        const nx = -dz / L * sgn, nz = dx / L * sgn;
        const T0 = [P0[0], y - SK, P0[1]], T1 = [P1[0], y - SK, P1[1]];
        db.tri([P0[0], y, P0[1]], [P1[0], y, P1[1]], T1, [0, 0], [1, 0], [1, 1], EDGE, [nx, 0, nz]);
        db.tri([P0[0], y, P0[1]], T1, T0, [0, 0], [1, 1], [0, 1], EDGE, [nx, 0, nz]);
      };
      side(L0, L1, 1);
      side(R0, R1, -1);
      dist += segLen;
    }
    const deckMesh = new THREE.Mesh(db.build(), matDeck);
    deckMesh.castShadow = true; deckMesh.receiveShadow = true;
    if (deckMesh.geometry) g.add(deckMesh);

    // ---- 栏杆：立柱 + 上下两道横杆，左右两侧 ----
    const rb = new GeoBuilder();
    const nSeg = pts.length;
    for (let i = 0; i < nSeg; i++) {
      const a = pts[Math.max(0, i - 1)], c = pts[Math.min(nSeg - 1, i + 1)];
      const dx = c[0] - a[0], dz = c[1] - a[1];
      const L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L;
      for (const side of [-1, 1]) {
        const px = pts[i][0] + nx * half * side;
        const pz = pts[i][1] + nz * half * side;
        // 立柱：从桥面到 +POST_H
        addBox(rb, px, y + POST_H / 2 + 0.02, pz, 0.11, POST_H, 0.11, 0, new THREE.Color('#6f552f'));
      }
    }
    // 两侧横杆：沿整条桥的连续长方体
    for (const side of [-1, 1]) {
      const path = offsetPolyline(pts, half * side);
      for (const railH of [POST_H - 0.48, POST_H - 0.08]) {
        addRailSegs(rb, path, y + railH, 0.09, new THREE.Color('#7c5c36'));
      }
    }
    const railMesh = new THREE.Mesh(rb.build(), matWood);
    railMesh.castShadow = true;
    if (railMesh.geometry) g.add(railMesh);

    decks.push({ p: w.deck, w: DECK_W, y: y + 0.02 });
  }
  return { group: g, decks };
}

/** 在 (cx,cy,cz) 放一个尺寸 sx*sy*sz、绕 Y 转 yaw 的盒子进 GeoBuilder */
function addBox(b, cx, cy, cz, sx, sy, sz, yaw, col) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const P = (x, y, z) => {
    const X = x * cs + z * sn, Z = -x * sn + z * cs;
    return [cx + X, cy + y, cz + Z];
  };
  const C = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
  for (const [nx, ny, nz] of C) {
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const a = P(nx * hx, ny * hy, nz * hz);
    const b1 = ax ? P(-nx * hx, ny * hy, nz * hz) : P(nx * hx, -ny * hy, nz * hz);
    const b2 = ax ? P(-nx * hx, ny * hy, nz * hz) : P(nx * hx, ny * hy, -nz * hz);
    const d = P(nx * hx, ny * hy, nz * hz);
    // 统一正面绕向：法线朝外
    const perp = ax ? 1 : (ay ? 1 : -1);
    b.tri(a, b1, b2, [0, 0], [1, 0], [1, 1], col, [nx, ny, nz]);
    b.tri(a, b2, d, [0, 0], [1, 1], [0, 1], col, [nx, ny, nz]);
  }
}

/** 沿折线铺一根连续横杆（截面 sq*sq） */
function addRailSegs(b, path, y, sq, col) {
  const h = sq / 2;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], c = path[i];
    const dx = c[0] - a[0], dz = c[1] - a[1];
    const L = Math.hypot(dx, dz);
    if (L < 0.02) continue;
    addBox(b, (a[0] + c[0]) / 2, y, (a[1] + c[1]) / 2, L, sq, sq, Math.atan2(dx, dz), col);
  }
}

/* -------------------------------------------------- 贴到地形上 */
/**
 * 把多边形切成小三角形再贴地。
 * 直接 drape 大三角形是不行的：三角形只有三个顶点，中间跨过山头就会整片浮在空中。
 */
export function addDrapedPoly(b, pts, yOff, col, uvScale, terrain, maxEdge = 9, skip = null, flatY = null) {
  const contour = pts.map(([x, z]) => V2(x, z));
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { return; }

  const vert = (i) => [contour[i].x, contour[i].y];
  const midCache = new Map();
  const keyOf = (a, b) => {
    const k1 = `${a[0].toFixed(2)},${a[1].toFixed(2)}`;
    const k2 = `${b[0].toFixed(2)},${b[1].toFixed(2)}`;
    return k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1;
  };
  const mid = (a, b) => {
    const k = keyOf(a, b);
    let m = midCache.get(k);
    if (!m) {
      m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      midCache.set(k, m);
    }
    return m;
  };

  const out = [];
  const push = (a, bb, c, depth) => {
    if (depth < 7) {
      const e = [
        [Math.hypot(bb[0] - a[0], bb[1] - a[1]), a, bb, c],
        [Math.hypot(c[0] - bb[0], c[1] - bb[1]), bb, c, a],
        [Math.hypot(a[0] - c[0], a[1] - c[1]), c, a, bb],
      ].sort((p1, p2) => p2[0] - p1[0])[0];
      if (e[0] > maxEdge) {
        const [_, p1, p2, p3] = e;
        const m = mid(p1, p2);
        push(p1, m, p3, depth + 1);
        push(m, p2, p3, depth + 1);
        return;
      }
    }
    out.push([a, bb, c]);
  };

  for (const t of tris) {
    const A = vert(t[0]), B = vert(t[1]), C = vert(t[2]);
    // 统一绕向朝上
    const cross = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
    if (cross > 0) push(A, C, B, 0); else push(A, B, C, 0);
  }

  for (const [a, bb, c] of out) {
    if (skip) {
      const mx = (a[0] + bb[0] + c[0]) / 3;
      const mz = (a[1] + bb[1] + c[1]) / 3;
      if (skip(mx, mz)) continue;
    }
    // flatY 给了就说明这是水面：湖面必须是一个水平面，跟着地形起伏会变成"山坡上的水渍"
    const h = flatY !== null ? () => flatY : (p) => (terrain ? terrain.sample(p[0], p[1]) : 0) + yOff;
    b.tri(
      [a[0], h(a), a[1]], [bb[0], h(bb), bb[1]], [c[0], h(c), c[1]],
      [a[0] * uvScale, a[1] * uvScale], [bb[0] * uvScale, bb[1] * uvScale], [c[0] * uvScale, c[1] * uvScale],
      col, [0, 1, 0]
    );
  }
}

/** 把一批顶点按地形抬高（用于道路、草地、广场这些跟着地面走的表面） */
function drape(geo, terrain, radius = 0) {
  if (!geo || !terrain) return geo;
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    let h = terrain.sample(x, z);
    if (radius > 0) {
      // 取周围几个点的最大值：地形是三角面，路带顶点之间是直线，
      // 只采样中心点会在凸起处切进地形里（实测最深切进去 24cm）
      h = Math.max(h,
        terrain.sample(x + radius, z), terrain.sample(x - radius, z),
        terrain.sample(x, z + radius), terrain.sample(x, z - radius));
    }
    p.setY(i, p.getY(i) + h);
  }
  p.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/* ------------------------------------------------------------ 主入口 */
export function buildWorld(scene, data, tex, terrain) {
  const meta = data.meta;
  const campus = meta.campus;
  const group = new THREE.Group();
  group.name = 'world';
  scene.add(group);

  /* ---------- 材质 ---------- */
  const grassMap = tiled(tex.grass, 6);
  const grassNor = tiled(tex.grassN, 6);
  // 2K 沥青：一格 6.5m，颗粒尺度接近真实路面；带粗糙度贴图，湿/干反光不一样
  const asphaltMap = tiled(tex.asphalt, 6.5);
  const asphaltNor = tiled(tex.asphaltN, 6.5);
  // 2K 地砖：一格 3.2m，砖缝尺度接近人行道常见的 30cm 方砖
  const paverMap = tiled(tex.paver, 3.2);
  const paverNor = tiled(tex.paverN, 3.2);
  const roofMap = tiled(tex.roof, 4);

  // 花江校区图书馆：用户提供门口照片里有一整面弧形玻璃幕墙
  const libraryTex = tex.libraryEntrance || null;
  const libraryMat = libraryTex ? new THREE.MeshStandardMaterial({
    map: libraryTex, roughness: 0.52, metalness: 0.15,
    side: THREE.DoubleSide, color: 0xffffff,
  }) : null;

  const matGrass = new THREE.MeshStandardMaterial({
    map: grassMap, normalMap: grassNor, normalScale: new THREE.Vector2(0.7, 0.7),
    roughness: 0.96, metalness: 0, vertexColors: true,
  });
  const matGround = new THREE.MeshStandardMaterial({
    map: (() => { const t = tex.grass.clone(); t.needsUpdate = true; t.repeat.set(12000 / 7, 12000 / 7); return t; })(),
    normalMap: (() => { const t = tex.grassN.clone(); t.needsUpdate = true; t.repeat.set(12000 / 7, 12000 / 7); return t; })(),
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 0.96, metalness: 0,
  });
  const matAsphalt = new THREE.MeshStandardMaterial({
    map: asphaltMap, normalMap: asphaltNor, normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.82, metalness: 0.02,
    roughnessMap: tex.asphaltR ? tiled(tex.asphaltR, 6.5) : null,
    envMapIntensity: 0.6,
  });
  const matPaver = new THREE.MeshStandardMaterial({
    map: paverMap, normalMap: paverNor, normalScale: new THREE.Vector2(1.0, 1.0),
    color: 0xe9e6df, roughness: 0.9, metalness: 0.02,
    roughnessMap: tex.paverR ? tiled(tex.paverR, 3.2) : null,
    envMapIntensity: 0.5,
  });
  const matMark = new THREE.MeshStandardMaterial({ color: 0xd8d2be, roughness: 0.7, metalness: 0 });
  const matWater = new THREE.MeshStandardMaterial({
    color: 0x33627d, roughness: 0.28, metalness: 0.35, transparent: true, opacity: 0.94,
  });
  const matRoof = new THREE.MeshStandardMaterial({
    map: roofMap, vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide,
  });
  // 立面材质：每个预设一份，建筑可以单独指定用哪套
  const wallMaterials = new Map();
  const facades = tex.facades || { facadeA: tex.facadeA, facadeB: tex.facadeB };
  for (const [id, f] of Object.entries(facades)) {
    wallMaterials.set(id, new THREE.MeshStandardMaterial({
      map: f.day, vertexColors: true, roughness: 0.84, metalness: 0,
      emissive: 0xffffff, emissiveMap: f.night, emissiveIntensity: 0, side: THREE.DoubleSide,
    }));
  }
  const DEFAULT_FACADE_A = wallMaterials.has('facadeA') ? 'facadeA' : [...wallMaterials.keys()][0];
  const DEFAULT_FACADE_B = wallMaterials.has('facadeB') ? 'facadeB' : DEFAULT_FACADE_A;

  /* ---------- 地形 ---------- */
  if (terrain) {
    group.add(terrain.buildMesh(tex));
    // 网格之外还有一圈，用很低的大平面兜底，靠雾遮住接缝
    const edge = new THREE.Mesh(
      new THREE.PlaneGeometry(12000, 12000),
      new THREE.MeshStandardMaterial({ color: 0x55663f, roughness: 0.98 })
    );
    edge.rotation.x = -Math.PI / 2;
    edge.position.y = -40;
    edge.name = 'ground';
    edge.receiveShadow = true;
    group.add(edge);
  } else {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(12000, 12000), matGround);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = 'ground';
    group.add(ground);
  }

  /* ---------- 校园地块 + 绿地（草） ---------- */
  const grassB = new GeoBuilder();
  // 有真实地形时不要这层大草地：2.4km 的多边形顶点太稀，drape 之后会切进山体
  if (!terrain) addFlatPoly(grassB, campus, 0.002, new THREE.Color('#ffffff'), 1);
  for (const g of data.ground) {
    if (g.k !== 'green' && g.k !== 'forest') continue;
    // 有真实地形时不要再铺这层草地多边形：地形本身就是草地，
    // 而一个大多边形只有几个顶点，跨过山坡就会整片浮在空中
    if (terrain) continue;
    addFlatPoly(grassB, g.p, 0.09, new THREE.Color(g.k === 'green' ? '#e8efd8' : '#cfe0b4'), 1);
  }
  // 彩虹大道两侧的花圃：数据生成器输出连续的 flowerbed 多边形。
  // 花圃底座贴地，花带用 instanced 低模花簇表现，沿长边成排种植。
  const FLOWERBED_H = 0.62;
  const flowerB = new GeoBuilder();
  const flowerWallB = new GeoBuilder();
  const flowerSpots = [];
  const grassSpots = [];
  for (const g of data.ground) {
    if (g.k !== 'flowerbed') continue;
    // 花圃不是一块浮起来的路面：底面贴原地形，四周是实体矮墙，内部土面只抬 24cm。
    // 立体花池：墙高 0.62m，顶部草坪抬高 0.62m；宽度由数据生成器控制在 1.35m。
    addFlowerbedWalls(flowerWallB, g.p, 0, FLOWERBED_H, new THREE.Color('#6e5138'));
    addDrapedPoly(flowerB, g.p, FLOWERBED_H, new THREE.Color('#ffffff'), 1 / 2.5, terrain, 4.5);
    for (let i = 0; i < g.p.length; i++) {
      const a = g.p[i], bb = g.p[(i + 1) % g.p.length];
      const dx = bb[0] - a[0], dz = bb[1] - a[1];
      const L = Math.hypot(dx, dz);
      if (L < 8) continue;
      const ux = dx / L, uz = dz / L;
      const nx = -uz, nz = ux;
      for (let d = 2.5; d < L - 1; d += 3.6) {
        const x = a[0] + ux * d + nx * 0.8;
        const z = a[1] + uz * d + nz * 0.8;
        const baseY = (terrain ? terrain.sample(x, z) : 0) + FLOWERBED_H;
        // baseY 是花池顶部，不是原始地面；所有茎、叶、花都从这里起，避免长到路面。
        flowerSpots.push({ x, z, baseY, rot: Math.atan2(ux, uz), color: flowerSpots.length % 5 });
        // 花圃里铺低矮草簇，沿花带两侧交错分布
        grassSpots.push({ x: x + nx * 0.55, z: z + nz * 0.55, baseY, rot: Math.atan2(ux, uz), color: 0 });
        grassSpots.push({ x: x - nx * 0.55, z: z - nz * 0.55, baseY, rot: Math.atan2(ux, uz), color: 0 });
      }
    }
  }
  const flowerGeo = flowerB.build();
  if (flowerGeo) {
    // addDrapedPoly 已经采样地形高度，不能再 drape 一遍，否则整个花圃会漂浮。
    // 花池顶面是草坪，不是悬空的棕色路面；土色只保留在四周矮墙上。
    const flowerMesh = new THREE.Mesh(flowerGeo, matGrass.clone());
    flowerMesh.name = 'rainbow-flowerbeds-grass';
    flowerMesh.material.color.set('#ffffff');
    flowerMesh.receiveShadow = true;
    group.add(flowerMesh);
  }
  const flowerWallGeo = flowerWallB.build();
  if (flowerWallGeo) {
    const flowerWalls = new THREE.Mesh(drape(flowerWallGeo, terrain), matPaver.clone());
    flowerWalls.name = 'rainbow-flowerbeds-walls';
    flowerWalls.material.color.set('#8a6b4a');
    flowerWalls.castShadow = true;
    flowerWalls.receiveShadow = true;
    group.add(flowerWalls);
  }
  if (flowerSpots.length) group.add(makeFlowers(flowerSpots));
  if (grassSpots.length) group.add(makeFlowerGrass(grassSpots));

  const grassGeo = drape(grassB.build(), terrain);
  if (grassGeo) {
    const grassMesh = new THREE.Mesh(grassGeo, matGrass);
    grassMesh.receiveShadow = true;
    grassMesh.name = 'campus';
    group.add(grassMesh);
  }

  /* ---------- 球场 / 停车场（铺装） ---------- */
  const PITCH = {
    soccer: '#5f8b4a', basketball: '#a8604a', tennis: '#3d7d8c', volleyball: '#a88a4c',
    badminton: '#63898f', pickleball: '#4f7f6e', table_tennis: '#7a7f88', unknown: '#6d7f5e',
  };
  // 停车场用铺装贴图；球场和跑道是塑胶/草皮，用纯色材质才对
  const courtB = new GeoBuilder();     // 停车场
  const pitchB = new GeoBuilder();     // 球场 + 跑道
  for (const g of data.ground) {
    if (g.k === 'parking') addDrapedPoly(courtB, g.p, 0.16, new THREE.Color('#b8b6b0'), 1, terrain);
  }
  for (const p of data.pitches) {
    // 足球场：先铺一圈红色塑胶跑道，再铺里面的草皮
    if (p.s === 'soccer' && p.p.length >= 3) {
      let sum = 0;
      for (let i = 0; i < p.p.length; i++) {
        const a = p.p[i], b = p.p[(i + 1) % p.p.length];
        sum += a[0] * b[1] - b[0] * a[1];
      }
      if (Math.abs(sum / 2) > 3000) {
        const ring = outwardRing(p.p, 7.5);
        if (ring) addDrapedPoly(pitchB, ring, 0.13, new THREE.Color('#b8493a'), 1, terrain);
      }
    }
    addDrapedPoly(pitchB, p.p, 0.14, new THREE.Color(PITCH[p.s] || PITCH.unknown), 1, terrain);
  }

  if (courtB.p.length) {
    const courtMesh = new THREE.Mesh(courtB.build(), matPaver.clone());
    courtMesh.material.vertexColors = true;
    courtMesh.receiveShadow = true;
    courtMesh.name = 'parking';
    group.add(courtMesh);
  }
  if (pitchB.p.length) {
    const pitchMesh = new THREE.Mesh(pitchB.build(), new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.93, metalness: 0,
    }));
    pitchMesh.receiveShadow = true;
    pitchMesh.name = 'groundpatches';
    group.add(pitchMesh);
  }

  /* ---------- 道路 ---------- */
  const asphaltB = new GeoBuilder();
  const paverB = new GeoBuilder();
  const markB = new GeoBuilder();
  const waterPoly = new GeoBuilder();
  const ASPHALT = new Set(['secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service']);
  const WALK = new THREE.Color('#ffffff');

  const curbB = new GeoBuilder();
  const stepB = new GeoBuilder();
  const CURB_Y = 0.22;          // 人行道比路面高 16cm

  // 有桥面的水面：湖里的那段路不再画（桥已经架在上面了），
  // 否则透过半透明的湖水能看见"水下还有一条路"。
  const deckLakes = [];
  for (const w of data.water) {
    if (!w.deck) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of w.p) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    deckLakes.push({ p: w.p, minX, maxX, minZ, maxZ, holes: w.holes || null });
  }
  const overWater = (x, z) => {
    for (const d of deckLakes) {
      if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
      if (!pointInPoly(x, z, d.p)) continue;
      if (d.holes) {
        let hole = false;
        for (const h of d.holes) if (pointInPoly(x, z, h)) { hole = true; break; }
        if (hole) continue;
      }
      return true;
    }
    return false;
  };

  // 地形网格只覆盖 ±half 米；超出这个范围的地方没有起伏地面，画上去就是悬空的一条带子
  const LIMIT = terrain ? terrain.half - 120 : Infinity;
  const outside = (x, z) => Math.abs(x) > LIMIT || Math.abs(z) > LIMIT;
  const skipQuad = (x, z) => outside(x, z) || overWater(x, z);

  for (const r of data.roads) {
    if (r.k === 'river') { addRibbon(waterPoly, r.p, r.w, 0.10, new THREE.Color('#ffffff'), 1 / 8); continue; }

    if (r.k === 'steps') {
      addSteps(stepB, r.p, r.w, WALK, 1 / 3.5);
      continue;
    }
    if (ASPHALT.has(r.k)) {
      if (r.w >= 5) {
        const SW = 1.7;                                  // 人行道宽 1.7m
        for (const side of [-1, 1]) {
          const off = offsetPolyline(r.p, side * (r.w / 2 + SW / 2));
          addRibbon(paverB, off, SW, CURB_Y, WALK, 1 / 3.5, null, skipQuad, 1.5);   // 两侧的人行道
          addCurb(curbB, offsetPolyline(r.p, side * (r.w / 2)), 0.06, 0, CURB_Y, WALK, 1 / 3.5, outside); // 靠路那侧的缘石
          // 外侧也压一圈裙边：地形有起伏时，人行道外沿不会露出一条悬空的缝
          addCurb(curbB, offsetPolyline(r.p, side * (r.w / 2 + SW)), 0.05, -0.45, CURB_Y, WALK, 1 / 3.5, outside);
        }
      }
      addRibbon(asphaltB, r.p, r.w, 0.09, WALK, 1 / 5, true, skipQuad);   // 沥青略高于草地，带车辙明暗
      if (r.w >= 7) addDashes(markB, r.p, 0.13, WALK);
    } else {
      addRibbon(paverB, r.p, Math.max(r.w, 1.6), 0.18, WALK, 1 / 3.5, null, skipQuad, 1.5);  // 步道略高于草地
      addCurb(curbB, r.p, Math.max(r.w, 1.6), -0.45, 0.18, WALK, 1 / 3.5, outside);
    }
  }

  const roadMesh = new THREE.Mesh(drape(asphaltB.build(), terrain, 1.2), matAsphalt);
  roadMesh.receiveShadow = true;
  roadMesh.name = 'roads';
  group.add(roadMesh);

  const curbMesh = new THREE.Mesh(drape(curbB.build(), terrain, 0.8), matPaver);
  curbMesh.receiveShadow = true;
  curbMesh.castShadow = true;
  curbMesh.name = 'curbs';
  group.add(curbMesh);

  const stepMesh = new THREE.Mesh(drape(stepB.build(), terrain, 0.8), matPaver);
  stepMesh.receiveShadow = true;
  stepMesh.castShadow = true;
  stepMesh.name = 'steps';
  group.add(stepMesh);

  const walkMesh = new THREE.Mesh(drape(paverB.build(), terrain, 0.2), matPaver);
  walkMesh.receiveShadow = true;
  walkMesh.name = 'sidewalk';
  group.add(walkMesh);

  const markMesh = new THREE.Mesh(drape(markB.build(), terrain, 1.2), matMark);
  markMesh.name = 'markings';
  group.add(markMesh);

  // 手补的湖（桥两边）要沿着路挖一条走廊，不然水会漫到路面上
  const roadSegs = [];
  for (const r of data.roads) {
    if (r.k === 'river') continue;
    for (let i = 1; i < r.p.length; i++) {
      roadSegs.push([r.p[i - 1][0], r.p[i - 1][1], r.p[i][0], r.p[i][1], r.w / 2]);
    }
  }
  const segDist2 = (px, pz, ax, az, bx, bz) => {
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx, qz = az + t * dz;
    return Math.hypot(px - qx, pz - qz);
  };
  for (const w of data.water) {
    // 不再沿路挖走廊：桥面是靠地形抬高出来的，水面应该是完整的一片
    const skip = null;
    // 水位由 carveLakes 算好并写在 w.level 上：地形已经按这个水位挖成盆地
    let level = 0.1;
    if (w.level !== undefined) level = w.level;
    else if (terrain) {
      const hs = [];
      for (const [px, pz] of w.p) hs.push(terrain.sample(px, pz));
      hs.sort((a, b) => a - b);
      level = hs[Math.floor(hs.length * 0.3)] + 0.15;
    }
    addDrapedPoly(waterPoly, w.p, 0.10, new THREE.Color('#ffffff'), 1 / 8, terrain, 9, skip, level);
  }
  const bw = buildBoardwalks(data, terrain);
  if (bw.group.children.length) group.add(bw.group);

  const islands = buildIslands(data, matGrass);
  if (islands) group.add(islands);

  const waterMesh = new THREE.Mesh(waterPoly.build(), matWater);
  waterMesh.name = 'water';
  group.add(waterMesh);

  /* ---------- 建筑 ---------- */
  // 每套立面一个 builder，最后各自合成一个 mesh
  const wallBuilders = new Map();
  const wallBuilderFor = (id) => {
    let b = wallBuilders.get(id);
    if (!b) { b = new GeoBuilder(); wallBuilders.set(id, b); }
    return b;
  };
  const roofB = new GeoBuilder();
  const signB = new GeoBuilder();
  const doorB = new GeoBuilder();
  const colliders = [];
  const DORM = new Set(['dormitory', 'apartments']);

  for (const bd of data.buildings) {
    // 图书馆的实体模型由 library.js 建立，但仍注册完整碰撞/门口数据，避免穿模。
    if (bd.suppress_for_library) continue;
    const pts = bd.p;
    if (bd.library_photo) {
      let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
      for (const [x,z] of pts) { minX=Math.min(minX,x);maxX=Math.max(maxX,x);minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z); }
      colliders.push({ p: bd.p, h: bd.h, baseY: (() => { let lo = Infinity; for (const [x,z] of bd.p) lo = Math.min(lo, terrain ? terrain.sample(x,z) : 0); return lo - 1.2; })(),
        minX,maxX,minZ,maxZ,n: bd.n,k: bd.k,door:bd.door || [maxX+0.3,(minZ+maxZ)/2],dir:bd.dir || [1,0],dw:bd.dw || Math.min(12,(maxZ-minZ)*0.5) });
      continue;
    }
    if (pts.length < 3) continue;
    const h = bd.h;
    const floors = Math.max(1, bd.f || Math.round(h / 3.3));
    const floorH = h / floors;
    const isDorm = DORM.has(bd.k);
    // 这栋楼用哪套立面：自己指定 > 按类型默认
    const facadeId = (bd.tex && wallMaterials.has(bd.tex))
      ? bd.tex
      : (isDorm ? DEFAULT_FACADE_B : DEFAULT_FACADE_A);
    const target = wallBuilderFor(facadeId);
    bd.__facade = facadeId;
    // 贴图会带自己的颜色，顶点色只做轻微区分
    // 桂电的楼多是米白/浅灰外墙 + 灰蓝屋面，这里统一往这个色调上靠
    const base = new THREE.Color(bd.c).lerp(new THREE.Color('#e6e2d8'), 0.55);
    const roofCol = isDorm
      ? new THREE.Color('#8d8578')
      : new THREE.Color('#7d8894');

    // 楼基高度：取轮廓上一个最低点再往下 1.2m，坡地上也不会露缝
    let baseY = 0;
    if (terrain) {
      let lo = Infinity;
      for (const [x, z] of pts) lo = Math.min(lo, terrain.sample(x, z));
      baseY = lo - 1.2;
    }

    let cum = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b2 = pts[(i + 1) % pts.length];
      const len = Math.hypot(b2[0] - a[0], b2[1] - a[1]);
      if (len < 0.6) continue;
      const u0 = cum / 3.6, u1 = (cum + len) / 3.6;
      cum += len;
      const nrm = [-(b2[1] - a[1]) / len, 0, (b2[0] - a[0]) / len];
      const A0 = [a[0], baseY, a[1]], B0 = [b2[0], baseY, b2[1]];
      const A1 = [a[0], baseY + h, a[1]], B1 = [b2[0], baseY + h, b2[1]];
      target.tri(A0, B0, B1, [u0, 0], [u1, 0], [u1, floors], base, nrm);
      target.tri(A0, B1, A1, [u0, 0], [u1, floors], [u0, floors], base, nrm);
    }

    const contour = pts.map(([x, z]) => V2(x, z));
    let tris = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch (e) { tris = []; }
    for (const t of tris) {
      let a = contour[t[0]], b2 = contour[t[1]], c = contour[t[2]];
      const cross = (b2.x - a.x) * (c.y - a.y) - (b2.y - a.y) * (c.x - a.x);
      if (cross > 0) { const tmp = b2; b2 = c; c = tmp; }
      roofB.tri([a.x, baseY + h, a.y], [b2.x, baseY + h, b2.y], [c.x, baseY + h, c.y],
        [a.x, a.y], [b2.x, b2.y], [c.x, c.y], roofCol, [0, 1, 0]);
    }

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    colliders.push({
      p: pts, h, baseY, minX, maxX, minZ, maxZ, n: bd.n || '', k: bd.k,
      door: bd.door || null, dir: bd.dir || null, dw: bd.dw || 0,
    });

    // 门口：门洞 + 雨棚 + 门前台阶，让人一眼看出来从哪儿进
    if (bd.door && bd.dir) {
      const [nx, nz] = bd.dir;
      const tx = -nz, tz = nx;
      const half = (bd.dw || 3.2) / 2;
      // door 点比墙面外凸 0.3m（用来判断"站在门口"），画门板时要贴回墙面上
      const cx = bd.door[0] - nx * 0.28, cz = bd.door[1] - nz * 0.28;
      const doorH = 2.9;
      // 门要立在地面上，不是立在 y=0；地形有起伏，楼基也各不相同
      const dy = terrain ? terrain.sample(cx, cz) : 0;
      const A = [cx - tx * half, dy, cz - tz * half];
      const B = [cx + tx * half, dy, cz + tz * half];
      const C = [cx + tx * half, dy + doorH, cz + tz * half];
      const D = [cx - tx * half, dy + doorH, cz - tz * half];
      const dark = new THREE.Color('#2f353a');
      doorB.tri(A, B, C, [0, 0], [1, 0], [1, 1], dark, [nx, 0, nz]);
      doorB.tri(A, C, D, [0, 0], [1, 1], [0, 1], dark, [nx, 0, nz]);
      // 门框
      const frame = new THREE.Color('#cfc9bd');
      for (const s2 of [-1, 1]) {
        const fx = cx + tx * half * s2, fz = cz + tz * half * s2;
        const w = 0.18;
        const a1 = [fx - tx * w, dy, fz - tz * w];
        const b1 = [fx + tx * w, dy, fz + tz * w];
        const c1 = [fx + tx * w, dy + doorH + 0.12, fz + tz * w];
        const d1 = [fx - tx * w, dy + doorH + 0.12, fz - tz * w];
        doorB.tri(a1, b1, c1, [0, 0], [1, 0], [1, 1], frame, [nx, 0, nz]);
        doorB.tri(a1, c1, d1, [0, 0], [1, 1], [0, 1], frame, [nx, 0, nz]);
      }
      // 雨棚
      const oh = 0.12, od = 1.35, oy = 3.15;
      const p1 = [cx - tx * (half + 0.4), dy + oy, cz - tz * (half + 0.4)];
      const p2 = [cx + tx * (half + 0.4), dy + oy, cz + tz * (half + 0.4)];
      const p3 = [cx + tx * (half + 0.4) + nx * od, dy + oy, cz + tz * (half + 0.4) + nz * od];
      const p4 = [cx - tx * (half + 0.4) + nx * od, dy + oy, cz - tz * (half + 0.4) + nz * od];
      const canopy = new THREE.Color('#b9b3a6');
      doorB.tri(p1, p2, p3, [0, 0], [1, 0], [1, 1], canopy, [0, 1, 0]);
      doorB.tri(p1, p3, p4, [0, 0], [1, 1], [0, 1], canopy, [0, 1, 0]);
      // 门前台阶
      const step = new THREE.Color('#c9c4b9');
      const q1 = [cx - tx * (half + 0.6), dy + 0.035, cz - tz * (half + 0.6)];
      const q2 = [cx + tx * (half + 0.6), dy + 0.035, cz + tz * (half + 0.6)];
      const q3 = [cx + tx * (half + 0.6) + nx * 1.1, dy + 0.035, cz + tz * (half + 0.6) + nz * 1.1];
      const q4 = [cx - tx * (half + 0.6) + nx * 1.1, dy + 0.035, cz - tz * (half + 0.6) + nz * 1.1];
      doorB.tri(q1, q2, q3, [0, 0], [1, 0], [1, 1], step, [0, 1, 0]);
      doorB.tri(q1, q3, q4, [0, 0], [1, 1], [0, 1], step, [0, 1, 0]);
    }

    // 店招：贴在最靠路的那条边上
    if (bd.sign && bd.front) {
      const [f1, f2] = bd.front;
      const midX = (f1[0] + f2[0]) / 2, midZ = (f1[1] + f2[1]) / 2;
      let ox = 0, oz = 0;
      for (const [x, z] of pts) { ox += x; oz += z; }
      ox = ox / pts.length; oz = oz / pts.length;
      let nx = midX - ox, nz = midZ - oz;
      const nl = Math.hypot(nx, nz) || 1;
      nx /= nl; nz /= nl;
      const y0 = 3.05, y1 = 4.25, off = 0.1;
      const sy = (terrain ? terrain.sample(midX, midZ) : 0) - 1.2;
      const A = [f1[0] + nx * off, sy + y0, f1[1] + nz * off];
      const B = [f2[0] + nx * off, sy + y0, f2[1] + nz * off];
      const C = [f2[0] + nx * off, sy + y1, f2[1] + nz * off];
      const D = [f1[0] + nx * off, sy + y1, f1[1] + nz * off];
      const uv = signAtlasUV(bd.sign.i);
      const nrm = [nx, 0, nz];
      signB.tri(A, B, C, [uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]], WHITE, nrm);
      signB.tri(A, C, D, [uv[0], uv[1]], [uv[2], uv[3]], [uv[0], uv[3]], WHITE, nrm);
    }
  }

  const wallMeshes = [];
  for (const [id, b] of wallBuilders) {
    const geo = b.build();
    if (!geo) continue;
    const m = new THREE.Mesh(geo, wallMaterials.get(id));
    m.name = 'walls:' + id;
    wallMeshes.push(m);
    group.add(m);
  }
  for (const m of wallMeshes) {
    m.castShadow = true;
    m.receiveShadow = true;
  }
  if (doorB.p.length) {
    const doors = new THREE.Mesh(doorB.build(), new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide,
    }));
    doors.name = 'doors';
    doors.castShadow = true;
    doors.receiveShadow = true;
    group.add(doors);
  }

  const atlas = signAtlas(data.shops || []);
  const matSign = new THREE.MeshStandardMaterial({
    map: atlas.tex, side: THREE.DoubleSide, roughness: 0.55, metalness: 0,
    emissive: 0xffffff, emissiveMap: atlas.tex, emissiveIntensity: 0,
  });
  if (signB.p.length) {
    const signs = new THREE.Mesh(signB.build(), matSign);
    signs.name = 'signs';
    group.add(signs);
  }

  // 图书馆照片地标在 landmarks.js 中独立构建，避免与 OSM 楼体重复覆盖。

  const roofs = new THREE.Mesh(roofB.build(), matRoof);
  roofs.castShadow = true;
  roofs.receiveShadow = true;
  roofs.name = 'roofs';
  group.add(roofs);

  /* ---------- 立体花池碰撞 ---------- */
  // 花池是实体矮墙：人从路面靠近时不能直接穿过去；站到花池顶面则由 Heights 提供高度。
  for (const fb of data.ground) {
    if (fb.k !== 'flowerbed' || fb.p.length < 3) continue;
    let cx = 0, cz = 0;
    for (const [x, z] of fb.p) { cx += x; cz += z; }
    cx /= fb.p.length; cz /= fb.p.length;
    const base = terrain ? terrain.sample(cx, cz) : 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of fb.p) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    colliders.push({ p: fb.p, h: 0.62, baseY: base,
      minX, maxX, minZ, maxZ, n: '彩虹大道花圃', k: 'flowerbed', bedH: 0.62 });
  }

  /* ---------- 树 ---------- */
  // 道路占用索引：树干、电动车都不能摆在路面上
  const ROAD_CELL = 24;
  const roadIndex = new Map();
  const cellKey = (x, z) => Math.floor(x / ROAD_CELL) + ',' + Math.floor(z / ROAD_CELL);
  for (const r of data.roads) {
    if (r.k === 'river') continue;
    const half = r.w / 2;
    for (let i = 0; i < r.p.length - 1; i++) {
      const a = r.p[i], b = r.p[i + 1];
      const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
      const z0 = Math.min(a[1], b[1]), z1 = Math.max(a[1], b[1]);
      for (let cx = Math.floor(x0 / ROAD_CELL); cx <= Math.floor(x1 / ROAD_CELL); cx++) {
        for (let cz = Math.floor(z0 / ROAD_CELL); cz <= Math.floor(z1 / ROAD_CELL); cz++) {
          const k = cx + ',' + cz;
          let arr = roadIndex.get(k);
          if (!arr) roadIndex.set(k, (arr = []));
          arr.push([a[0], a[1], b[0], b[1], half]);
        }
      }
    }
  }
  // extra: 额外余量。树要留出人行道，电动车只要别停在沥青上就行
  const onRoad = (x, z, extra = 2.1) => {
    const cx = Math.floor(x / ROAD_CELL), cz = Math.floor(z / ROAD_CELL);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const arr = roadIndex.get((cx + i) + ',' + (cz + j));
        if (!arr) continue;
        for (const s of arr) {
          const dx = s[2] - s[0], dz = s[3] - s[1];
          const l2 = dx * dx + dz * dz;
          let t = l2 < 1e-9 ? 0 : ((x - s[0]) * dx + (z - s[1]) * dz) / l2;
          t = Math.max(0, Math.min(1, t));
          const qx = s[0] + t * dx, qz = s[1] + t * dz;
          if (Math.hypot(x - qx, z - qz) < s[4] + extra) return true;
        }
      }
    }
    return false;
  };

  const treeSpots = [];
  const near = [];
  for (const c of colliders) {
    if (c.maxX - c.minX > 400) continue;
    near.push(c);
  }
  const isBlocked = (x, z) =>
    near.some(c => x > c.minX - 1 && x < c.maxX + 1 && z > c.minZ - 1 && z < c.maxZ + 1 && pointInPoly(x, z, c.p));
  // 水面（含湖、河）上不能有树
  const inWaterArea = (x, z) => {
    for (const w of data.water) {
      if (w.k === 'island') continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [px, pz] of w.p) {
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      }
      if (x < minX - 2 || x > maxX + 2 || z < minZ - 2 || z > maxZ + 2) continue;
      if (pointInPoly(x, z, w.p)) return true;
    }
    for (const r of data.roads) {
      if (r.k !== 'river') continue;
      for (let i = 1; i < r.p.length; i++) {
        const [ax, az] = r.p[i - 1], [bx, bz] = r.p[i];
        const dx = bx - ax, dz = bz - az;
        const l2 = dx * dx + dz * dz;
        let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        if (Math.hypot(x - (ax + t * dx), z - (az + t * dz)) < r.w / 2 + 2) return true;
      }
    }
    return false;
  };
  const treeOK = (x, z) => !isBlocked(x, z) && !onRoad(x, z, 3.0) && !inWaterArea(x, z);
  for (const r of data.roads) {
    if (['residential', 'unclassified', 'service', 'track'].includes(r.k)) {
      // 校外的村道/机耕道，稀稀拉拉种一些
      let acc2 = 0;
      for (let i = 1; i < r.p.length; i++) {
        const [x1, z1] = r.p[i - 1], [x2, z2] = r.p[i];
        acc2 += Math.hypot(x2 - x1, z2 - z1);
        if (acc2 < 26) continue;
        acc2 = 0;
        if (rnd() < 0.35 && treeSpots.length < 900) {
          const dx = x2 - x1, dz = z2 - z1;
          const L = Math.hypot(dx, dz) || 1;
          const nx = -dz / L, nz = dx / L;
          const side = rnd() < 0.5 ? 1 : -1;
          const off = r.w / 2 + 3.2 + rnd() * 4.5;
          const t = 0.2 + rnd() * 0.6;
          const x = x1 + dx * t + nx * off * side;
          const z = z1 + dz * t + nz * off * side;
          if (treeOK(x, z)) treeSpots.push([x, z]);
        }
      }
      continue;
    }
    if (!['footway', 'path', 'pedestrian', 'cycleway'].includes(r.k)) continue;
    let acc = 0;
    for (let i = 1; i < r.p.length; i++) {
      const [x1, z1] = r.p[i - 1], [x2, z2] = r.p[i];
      acc += Math.hypot(x2 - x1, z2 - z1);
      if (acc < 16) continue;
      acc = 0;
      if (rnd() < 0.55) {
        const dx = x2 - x1, dz = z2 - z1;
        const L = Math.hypot(dx, dz) || 1;
        const nx = -dz / L, nz = dx / L;
        const side = rnd() < 0.5 ? 1 : -1;
        const off = r.w / 2 + 3.0 + rnd() * 3.2;
        const t = 0.2 + rnd() * 0.6;
        const x = x1 + dx * t + nx * off * side;
        const z = z1 + dz * t + nz * off * side;
        if (treeOK(x, z)) treeSpots.push([x, z]);
      }
    }
  }
  for (const g of data.ground) {
    if (g.k === 'forest') {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of g.p) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const area = (maxX - minX) * (maxZ - minZ);
      if (area > 2000000) continue;
      const count = Math.min(70, Math.floor(area / 700));
      for (let i = 0; i < count && treeSpots.length < 1200; i++) {
        const x = minX + rnd() * (maxX - minX);
        const z = minZ + rnd() * (maxZ - minZ);
        if (pointInPoly(x, z, g.p) && treeOK(x, z)) treeSpots.push([x, z]);
      }
      continue;
    }
    if (g.k !== 'green') continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of g.p) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const area = (maxX - minX) * (maxZ - minZ);
    const count = Math.min(26, Math.floor(area / 900));
    for (let i = 0; i < count; i++) {
      const x = minX + rnd() * (maxX - minX);
      const z = minZ + rnd() * (maxZ - minZ);
      if (pointInPoly(x, z, g.p) && treeOK(x, z)) treeSpots.push([x, z]);
    }
  }
  const trees = makeTrees(treeSpots, terrain);
  group.add(trees.trunks, trees.crowns);

  /* ---------- 共享电动车：沿人行道三五成群地停 ---------- */
  const bikeSpots = [];
  const bikeRoads = data.roads.filter(r => ['footway', 'path', 'pedestrian', 'service', 'residential'].includes(r.k));
  for (const r of bikeRoads) {
    if (bikeSpots.length > 190) break;
    let acc3 = 0;
    for (let i = 1; i < r.p.length; i++) {
      const [x1, z1] = r.p[i - 1], [x2, z2] = r.p[i];
      acc3 += Math.hypot(x2 - x1, z2 - z1);
      if (acc3 < 42) continue;
      acc3 = 0;
      if (rnd() > 0.12) continue;
      const dx = x2 - x1, dz = z2 - z1;
      const L = Math.hypot(dx, dz) || 1;
      const nx = -dz / L, nz = dx / L;
      const t = 0.2 + rnd() * 0.6;
      const bx = x1 + dx * t + nx * (r.w / 2 + 2.0);
      const bz = z1 + dz * t + nz * (r.w / 2 + 2.0);
      if (isBlocked(bx, bz) || onRoad(bx, bz, 0.3)) continue;
      const count = 3 + Math.floor(rnd() * 6);
      const rot = Math.atan2(nx, nz);
      const roll = rnd();
      const clusterType = roll < 0.42 ? 0 : (roll < 0.78 ? 1 : 2);
      for (let k = 0; k < count && bikeSpots.length < 220; k++) {
        // 一排里偶尔混进别的车
        const type = rnd() < 0.18 ? Math.floor(rnd() * 3) : clusterType;
        bikeSpots.push({
          x: bx + (dx / L) * k * 0.78,
          z: bz + (dz / L) * k * 0.78,
          rot: rot + (rnd() - 0.5) * 0.14,
          type,
        });
      }
    }
  }
  let bikesData = null;
  if (bikeSpots.length) {
    const meshes = makeBikes(bikeSpots, terrain);
    meshes.forEach((m, i) => { m.name = 'bikes-' + i; group.add(m); });
    bikesData = { meshes, spots: bikeSpots };
  }

  /* ---------- 校园边界 ---------- */
  const bpts = campus.map(([x, z]) => new THREE.Vector3(x, (terrain ? terrain.sample(x, z) : 0) + 0.6, z));
  bpts.push(bpts[0].clone());
  /* ---------- 远山（有真实地形就不用了）---------- */
  if (!terrain) {
    const mountains = buildMountains();
    group.add(mountains);
  }

  const boundary = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(bpts),
    new THREE.LineBasicMaterial({ color: 0xf2f0e8, transparent: true, opacity: 0.35 })
  );
  group.add(boundary);

  // 水面数据留一份给"掉水里"判定
  const waterAreas = data.water.map(w => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of w.p) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    return { p: w.p, minX, maxX, minZ, maxZ, level: w.level, holes: w.holes || null };
  });
  const rivers = data.roads.filter(r => r.k === 'river').map(r => ({ p: r.p, w: r.w }));

  return {
    group,
    colliders,
    waterAreas,
    decks: bw.decks,
    rivers,
    walls: wallMeshes,
    wallMats: [...wallMaterials.values(), matSign],
    wallMaterials,
    bikes: bikesData,
    campus,
    treeCount: treeSpots.length,
    stats: {
      buildings: data.buildings.length,
      roads: data.roads.length,
      pitches: data.pitches.length,
      trees: treeSpots.length,
      bikes: bikeSpots.length,
    },
  };
}

function makeFlowerGrass(spots) {
  const blade = new THREE.ConeGeometry(0.035, 0.22, 4);
  blade.translate(0, 0.11, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0x3f7b3d, roughness: 0.92 });
  const mesh = new THREE.InstancedMesh(blade, mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    p.set(s.x, s.baseY + 0.025, s.z);
    q.setFromAxisAngle(up, s.rot + (i % 3) * 0.7);
    const sc = 0.8 + (i % 4) * 0.12;
    scale.set(sc, sc, sc);
    m.compose(p, q, scale);
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = true;
  mesh.name = 'rainbow-flowerbeds-grass-clumps';
  return mesh;
}

// 花圃中的小花簇：花茎 + 三片叶子 + 一朵彩色花，InstancedMesh 批量渲染。
function makeFlowers(spots) {
  const stem = new THREE.CylinderGeometry(0.012, 0.018, 0.32, 5);
  stem.translate(0, 0.16, 0);
  const petal = new THREE.SphereGeometry(0.055, 6, 5);
  petal.scale(1, 0.65, 1);
  petal.translate(0, 0.38, 0);
  const stemMat = new THREE.MeshStandardMaterial({ color: 0x3c713d, roughness: 0.9 });
  const petalMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.78, metalness: 0,
  });
  const stems = new THREE.InstancedMesh(stem, stemMat, spots.length);
  const petals = new THREE.InstancedMesh(petal, petalMat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const palette = [0xf04b5f, 0xffc83d, 0xa65ce6, 0xff7a2f, 0xf6f0e8];
  const c = new THREE.Color();
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    const sc = 0.75 + (i % 5) * 0.08;
    p.set(s.x, s.baseY + 0.025, s.z);
    q.setFromAxisAngle(up, s.rot);
    scale.set(sc, sc, sc);
    m.compose(p, q, scale);
    stems.setMatrixAt(i, m);
    petals.setMatrixAt(i, m);
    c.setHex(palette[s.color % palette.length]);
    petals.setColorAt(i, c);
  }
  stems.instanceMatrix.needsUpdate = true;
  petals.instanceMatrix.needsUpdate = true;
  if (petals.instanceColor) petals.instanceColor.needsUpdate = true;
  stems.castShadow = true; petals.castShadow = true; petals.receiveShadow = true;
  const g = new THREE.Group();
  g.name = 'rainbow-flowerbeds-flowers';
  g.add(stems, petals);
  return g;
}

/* ---------------------------------------------------------- 树 */
// 叶簇贴图：一堆小叶子画在一张带透明通道的图上，靠 alphaTest 抠出树冠轮廓
function leafTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  for (let i = 0; i < 320; i++) {
    const x = 18 + rnd() * (S - 36);
    const y = 18 + rnd() * (S - 36);
    const r = 4 + rnd() * 8;
    const a = rnd() * Math.PI * 2;
    const hue = 84 + rnd() * 34;
    const light = 20 + rnd() * 22;
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.beginPath();
    g.ellipse(0, 0, r, r * 0.56, 0, 0, Math.PI * 2);
    g.fillStyle = `hsl(${hue}, ${34 + rnd() * 18}%, ${light}%)`;
    g.fill();
    g.strokeStyle = 'rgba(12,26,10,0.45)';
    g.lineWidth = 0.9;
    g.stroke();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// 树干 + 三根枝：合并成一个几何体
function trunkGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.10, 0.20, 3.9, 8, 1);
  trunk.translate(0, 1.95, 0);
  parts.push(trunk);
  for (let i = 0; i < 3; i++) {
    const br = new THREE.CylinderGeometry(0.03, 0.075, 1.6, 6, 1);
    br.translate(0, 0.8, 0);
    br.rotateZ((i === 1 ? -1 : 1) * (0.42 + i * 0.16));
    br.rotateY(i * 2.2 + 0.4);
    br.translate(0, 3.05 + i * 0.22, 0);
    parts.push(br);
  }
  const merged = mergeGeometries(parts, false);
  merged.computeVertexNormals();
  return merged;
}

// 树冠：十几片"十字交叉"的叶片方片，撒在一个椭球里
function crownGeometry(count = 14) {
  const pos = [], nor = [], uv = [];
  const CY = 4.4, RX = 1.65, RY = 1.45, RZ = 1.65;
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    const a = rnd() * Math.PI * 2;
    const t = Math.acos(1 - 2 * rnd());
    const rr = 0.35 + rnd() * 0.65;
    const cx = Math.sin(t) * Math.cos(a) * RX * rr;
    const cy = CY + Math.cos(t) * RY * rr;
    const cz = Math.sin(t) * Math.sin(a) * RZ * rr;
    const size = 1.7 + rnd() * 1.2;

    for (let k = 0; k < 2; k++) {
      e.set((rnd() - 0.5) * 0.7, rnd() * Math.PI + k * Math.PI / 2, (rnd() - 0.5) * 0.5);
      m.makeRotationFromEuler(e);
      const p = corners.map(([x, y]) => {
        v.set(x * size, y * size, 0).applyMatrix4(m);
        return [cx + v.x, cy + v.y, cz + v.z];
      });
      n.set(0, 0, 1).applyMatrix4(m).normalize();
      const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (const idx of [0, 1, 2, 0, 2, 3]) {
        pos.push(p[idx][0], p[idx][1], p[idx][2]);
        nor.push(n.x, n.y, n.z);
        uv.push(uvs[idx][0], uvs[idx][1]);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

/* 用 InstancedMesh 画树，几百棵几个 draw call */
function makeTrees(spots, terrain) {
  const n = spots.length;
  const trunkGeo = trunkGeometry();
  const crownGeo = crownGeometry();
  const leafTex = leafTexture();

  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6a5238, roughness: 0.96, metalness: 0 });
  const crownMat = new THREE.MeshStandardMaterial({
    map: leafTex, alphaTest: 0.42, side: THREE.DoubleSide,
    roughness: 0.9, metalness: 0, color: 0xffffff,
  });
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking, map: leafTex, alphaTest: 0.42,
  });

  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, Math.max(1, n));
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, Math.max(1, n));
  crowns.customDepthMaterial = depthMat;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const col = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const [x, z] = spots[i];
    const sc = 0.7 + ((i * 37) % 55) / 100;
    p.set(x, terrain ? terrain.sample(x, z) : 0, z);
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (i * 1.7) % 6.28);
    s.set(sc, sc * (0.85 + ((i * 13) % 35) / 100), sc);
    m.compose(p, q, s);
    trunks.setMatrixAt(i, m);
    crowns.setMatrixAt(i, m);
    // 每棵树一点点色差，避免一片死绿
    col.setHSL(0.24 + ((i * 7) % 12) / 300, 0.28 + ((i * 3) % 8) / 40, 0.42 + ((i * 11) % 14) / 90);
    crowns.setColorAt(i, col);
  }
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  crowns.castShadow = true;
  crowns.receiveShadow = true;
  return { trunks, crowns };
}