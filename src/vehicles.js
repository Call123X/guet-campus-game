// 共享车辆：按用户给的实拍图建模
//   0 = 青绿色电动踏板车（车筐里放头盔那种）
//   1 = 黄色共享单车（美团那种，带前筐和辐条）
//   2 = 灰红色电动踏板车（Tower Go）
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();

function tint(g, hex) {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function box(w, h, d, hex, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  ));
  return tint(g, hex);
}

/** 圆角盒：车身、车筐这些别再用直角方块 */
function rbox(w, h, d, r, hex, x, y, z, rx = 0, ry = 0, rz = 0) {
  let g = new RoundedBoxGeometry(w, h, d, 1, Math.min(r, Math.min(w, h, d) * 0.45));
  g = mergeVertices(g);   // 圆角盒是非索引的，先合并顶点，别让顶点数翻三倍
  g.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1)
  ));
  return tint(g, hex);
}

/** 上窄下宽：把盒子的上半部分往里收，看起来像塑料件注塑出来的 */
function taper(g, k = 0.18, y0 = 0, y1 = 1) {
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = Math.min(1, Math.max(0, (y - y0) / (y1 - y0)));
    const f = 1 - k * t;
    pos.setX(i, pos.getX(i) * f);
    pos.setZ(i, pos.getZ(i) * f);
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

function cyl(rTop, rBot, h, hex, x, y, z, rx = 0, rz = 0, seg = 10) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  g.applyMatrix4(new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)),
    new THREE.Vector3(1, 1, 1)
  ));
  return tint(g, hex);
}

/** 两点之间一根圆管 */
function tube(a, b, r, hex, seg = 8) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  _v.copy(B).sub(A).normalize();
  _q.setFromUnitVectors(_up, _v);
  _m.compose(A.clone().add(B).multiplyScalar(0.5), _q, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(_m);
  return tint(g, hex);
}

/** 车轮：外胎 + 轮圈 + 轮毂，可选辐条 */
function wheel(z, r, tireR, tireHex, rimHex, spokes = 0) {
  const parts = [];
  const t = new THREE.TorusGeometry(r, tireR, 5, 14);
  t.rotateY(Math.PI / 2);
  t.translate(0, r, z);
  parts.push(tint(t, tireHex));

  const rim = new THREE.TorusGeometry(r - tireR * 1.4, tireR * 0.5, 4, 12);
  rim.rotateY(Math.PI / 2);
  rim.translate(0, r, z);
  parts.push(tint(rim, rimHex));

  const hub = new THREE.CylinderGeometry(r * 0.17, r * 0.17, 0.07, 10);
  hub.rotateZ(Math.PI / 2);
  hub.translate(0, r, z);
  parts.push(tint(hub, rimHex));

  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    const sx = 0;
    const sy = Math.sin(a) * (r - tireR * 1.6);
    const sz = Math.cos(a) * (r - tireR * 1.6);
    parts.push(tube([0, r, z], [sx, r + sy, z + sz], 0.006, rimHex, 4));
  }
  return parts;
}

/** 挡泥板：绕轮子的一段圆弧 */
function fender(z, r, hex, from = 0.35, span = Math.PI * 0.95, width = 0.075) {
  const g = new THREE.TorusGeometry(r, 0.016, 4, 14, span);
  g.rotateY(Math.PI / 2);
  g.rotateX(from);
  g.translate(0, r, z);
  return tint(g, hex);
}

function merge(parts) {
  // 统一成索引几何体再合并
  const flat = parts.map(p => (p.index ? p : mergeVertices(p)));
  const g = mergeGeometries(flat, false);
  g.computeVertexNormals();
  return g;
}

/* ------------------------------------------------ 踏板电动车 */
export function scooterGeometry(bodyHex, accentHex, seatHex = '#7e8386') {
  const dark = '#23262a';
  const metal = '#b9bdc0';
  const P = [];

  const R = 0.25;             // 10 寸轮
  const FRONT_Z = 0.57, REAR_Z = -0.56;

  P.push(...wheel(FRONT_Z, R, 0.042, dark, metal, 0));
  P.push(...wheel(REAR_Z, R, 0.045, dark, metal, 0));

  // 脚踏板（灰色，防滑）
  P.push(rbox(0.30, 0.06, 0.52, 0.02, '#8d9295', 0, 0.30, 0.02));
  P.push(rbox(0.26, 0.012, 0.46, 0.01, '#6f7478', 0, 0.333, 0.02));

  // 前护板（斜着立起来的那块，上沿收一点）
  const shield = rbox(0.34, 0.52, 0.10, 0.05, bodyHex, 0, 0.56, 0.40, -0.13, 0, 0);
  P.push(shield);
  P.push(rbox(0.30, 0.16, 0.05, 0.02, accentHex, 0, 0.38, 0.455, -0.13, 0, 0));

  // 车身（座下面的鼓包）：下宽上窄
  const rearBody = rbox(0.31, 0.36, 0.52, 0.10, bodyHex, 0, 0.54, -0.30);
  P.push(taper(rearBody, 0.22, 0.36, 0.72));
  P.push(rbox(0.27, 0.10, 0.38, 0.04, accentHex, 0, 0.73, -0.30));
  // 电池仓侧面
  P.push(rbox(0.325, 0.20, 0.34, 0.05, accentHex, 0, 0.44, -0.28));

  // 座椅：圆角坐垫 + 一点弧度
  P.push(rbox(0.25, 0.085, 0.42, 0.04, seatHex, 0, 0.795, -0.28));
  const seatTop = new THREE.SphereGeometry(0.125, 12, 8);
  seatTop.scale(1.0, 0.30, 1.72);
  seatTop.translate(0, 0.828, -0.28);
  P.push(tint(seatTop, seatHex));

  // 尾灯
  P.push(rbox(0.15, 0.055, 0.035, 0.015, '#c8342b', 0, 0.66, -0.552));
  // 后挡泥板 / 后货架
  P.push(fender(REAR_Z, R + 0.055, bodyHex, Math.PI * 0.55, Math.PI * 0.8, 0.08));

  // 前叉
  P.push(tube([0.075, 0.72, 0.44], [0.075, R, FRONT_Z], 0.016, metal));
  P.push(tube([-0.075, 0.72, 0.44], [-0.075, R, FRONT_Z], 0.016, metal));
  // 前挡泥板
  P.push(fender(FRONT_Z, R + 0.055, bodyHex, -Math.PI * 0.12, Math.PI * 0.85, 0.08));

  // 立管 + 车把
  P.push(cyl(0.035, 0.042, 0.34, bodyHex, 0, 0.87, 0.40, 0.12, 0));
  P.push(cyl(0.017, 0.017, 0.58, dark, 0, 1.04, 0.375, 0, Math.PI / 2, 8));
  P.push(cyl(0.024, 0.024, 0.10, '#3a3f44', 0.25, 1.04, 0.375, 0, Math.PI / 2, 8));
  P.push(cyl(0.024, 0.024, 0.10, '#3a3f44', -0.25, 1.04, 0.375, 0, Math.PI / 2, 8));
  // 仪表
  P.push(box(0.13, 0.05, 0.09, '#2b2f33', 0, 1.075, 0.40));
  P.push(box(0.10, 0.012, 0.06, '#7fd8c8', 0, 1.10, 0.40));
  // 大灯
  P.push(box(0.12, 0.07, 0.04, '#e8e4d8', 0, 0.70, 0.475));

  // 车筐（灰色，圆角薄板拼出来，别像个铁盒子）
  P.push(rbox(0.33, 0.025, 0.26, 0.012, '#9aa0a3', 0, 0.70, 0.56));
  P.push(rbox(0.33, 0.24, 0.022, 0.01, '#9aa0a3', 0, 0.82, 0.69));
  P.push(rbox(0.33, 0.24, 0.022, 0.01, '#9aa0a3', 0, 0.82, 0.43));
  P.push(rbox(0.022, 0.24, 0.26, 0.01, '#9aa0a3', 0.163, 0.82, 0.56));
  P.push(rbox(0.022, 0.24, 0.26, 0.01, '#9aa0a3', -0.163, 0.82, 0.56));
  P.push(rbox(0.35, 0.035, 0.28, 0.014, '#b6bbbe', 0, 0.945, 0.56));
  // 筐里的头盔（图里每辆车都放了）
  const helmet = new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55);
  helmet.translate(0, 0.80, 0.56);
  P.push(tint(helmet, accentHex));

  // 侧撑
  P.push(tube([-0.12, 0.30, -0.18], [-0.20, 0.02, -0.26], 0.012, dark, 6));

  const g = merge(P);
  g.translate(0, 0.045, 0);      // 外胎有 4.5cm 半径，抬起来让轮子正好落地
  return g;
}

/* ------------------------------------------------ 共享单车 */
export function bicycleGeometry(frameHex) {
  const dark = '#1f2123';
  const metal = '#c9ced1';
  const P = [];

  const R = 0.335;                 // 26 寸
  const FRONT_Z = 0.53, REAR_Z = -0.53;

  P.push(...wheel(FRONT_Z, R, 0.028, dark, frameHex, 8));
  P.push(...wheel(REAR_Z, R, 0.028, dark, frameHex, 8));

  // 底架：后轴 → 五通 → 头管
  const BB = [0, 0.30, -0.02];
  const HEAD = [0, 0.62, 0.40];
  const SEAT_T = [0, 0.92, -0.20];

  // 后下叉（两根）
  P.push(tube([0.055, 0.30, -0.02], [0.055, R, REAR_Z], 0.016, frameHex));
  P.push(tube([-0.055, 0.30, -0.02], [-0.055, R, REAR_Z], 0.016, frameHex));
  // 后上叉
  P.push(tube([0.03, 0.86, -0.215], [0.05, R, REAR_Z], 0.014, frameHex));
  P.push(tube([-0.03, 0.86, -0.215], [-0.05, R, REAR_Z], 0.014, frameHex));
  // 座管 / 下管 / 上管
  P.push(tube([0, 0.30, -0.02], SEAT_T, 0.022, frameHex));
  P.push(tube(BB, [0, 0.66, 0.36], 0.026, frameHex));
  P.push(tube([0, 0.86, -0.19], [0, 0.66, 0.36], 0.022, frameHex));
  // 头管 + 前叉
  P.push(tube([0, 0.62, 0.40], [0, 0.98, 0.36], 0.026, frameHex));
  P.push(tube([0.045, 0.66, 0.42], [0.045, R, FRONT_Z], 0.015, metal));
  P.push(tube([-0.045, 0.66, 0.42], [-0.045, R, FRONT_Z], 0.015, metal));
  // 车把（后掠）
  P.push(cyl(0.016, 0.016, 0.20, metal, 0, 0.99, 0.35, 0, Math.PI / 2, 8));
  P.push(tube([0.10, 0.99, 0.35], [0.27, 0.99, 0.28], 0.015, metal, 6));
  P.push(tube([-0.10, 0.99, 0.35], [-0.27, 0.99, 0.28], 0.015, metal, 6));
  P.push(cyl(0.021, 0.021, 0.11, dark, 0.25, 0.99, 0.283, 0, Math.PI / 2, 8));
  P.push(cyl(0.021, 0.021, 0.11, dark, -0.25, 0.99, 0.283, 0, Math.PI / 2, 8));

  // 车座
  const saddle = new THREE.SphereGeometry(0.085, 12, 8);
  saddle.scale(1.0, 0.42, 1.7);
  saddle.translate(0, 0.95, -0.21);
  P.push(tint(saddle, dark));
  P.push(tube([0, 0.90, -0.21], [0, 0.945, -0.21], 0.014, metal, 6));

  // 前筐（黑色网格筐）
  P.push(rbox(0.30, 0.022, 0.24, 0.01, dark, 0, 0.76, 0.56));
  P.push(rbox(0.30, 0.20, 0.018, 0.008, dark, 0, 0.86, 0.675));
  P.push(rbox(0.30, 0.20, 0.018, 0.008, dark, 0, 0.86, 0.445));
  P.push(rbox(0.018, 0.20, 0.24, 0.008, dark, 0.143, 0.86, 0.56));
  P.push(rbox(0.018, 0.20, 0.24, 0.008, dark, -0.143, 0.86, 0.56));
  P.push(tube([0, 0.76, 0.62], [0, 0.70, 0.50], 0.012, metal, 6));

  // 曲柄 + 脚踏
  P.push(cyl(0.05, 0.05, 0.09, metal, 0, 0.30, -0.02, 0, Math.PI / 2, 10));
  P.push(tube([0.06, 0.30, -0.02], [0.10, 0.14, 0.06], 0.012, metal, 6));
  P.push(tube([-0.06, 0.30, -0.02], [-0.10, 0.46, -0.10], 0.012, metal, 6));
  P.push(rbox(0.09, 0.022, 0.05, 0.01, dark, 0.11, 0.14, 0.07));
  P.push(rbox(0.09, 0.022, 0.05, 0.01, dark, -0.11, 0.46, -0.11));

  // 链罩 + 后挡泥板
  P.push(rbox(0.025, 0.10, 0.34, 0.01, frameHex, 0.075, 0.34, -0.20));
  P.push(fender(REAR_Z, R + 0.03, frameHex, Math.PI * 0.5, Math.PI * 0.7, 0.055));
  // 车梯
  P.push(tube([-0.08, 0.28, -0.16], [-0.16, 0.01, -0.24], 0.012, dark, 6));

  const g = merge(P);
  g.translate(0, 0.030, 0);
  return g;
}

export const VEHICLE_TYPES = [
  { name: 'scooter-teal', geo: () => scooterGeometry('#39b8ab', '#2f9d93'), seatY: 0.97, rearZ: -0.56, rearY: 0.295 },
  { name: 'bicycle', geo: () => bicycleGeometry('#efc02c'), seatY: 1.03, rearZ: -0.53, rearY: 0.365 },
  { name: 'scooter-grey', geo: () => scooterGeometry('#d5d9db', '#e2604c', '#6d7275'), seatY: 0.97, rearZ: -0.56, rearY: 0.295 },
];

const _cache = new Map();
export function vehicleGeometry(type) {
  const t = VEHICLE_TYPES[type] || VEHICLE_TYPES[0];
  if (!_cache.has(t.name)) _cache.set(t.name, t.geo());
  return _cache.get(t.name);
}

export function vehicleMaterial() {
  return new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.62, metalness: 0.18,
  });
}