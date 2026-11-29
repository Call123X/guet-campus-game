// 行人：用 InstancedMesh 画，几十个人也只有 6 个 draw call
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const SKIN = new THREE.Color('#e7b48e');
const HAIR = new THREE.Color('#191411');
const JEANS = new THREE.Color('#41536e');

const SHIRT_COLORS = [
  '#eef2f5', '#2e6f9e', '#c94f4f', '#3f7a5a', '#e0c060', '#5b5f78',
  '#f0f0ec', '#8a5a8f', '#2f3a44', '#d98b3f',
];

function tint(geo, c) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function headGeometry() {
  const skull = new THREE.SphereGeometry(0.105, 12, 9);
  skull.scale(0.93, 1.08, 0.96);
  tint(skull, SKIN);
  const hair = new THREE.SphereGeometry(0.112, 12, 9, 0, Math.PI * 2, 0, Math.PI * 0.62);
  hair.rotateX(-0.06);
  tint(hair, HAIR);
  return mergeGeometries([skull, hair]);
}

function torsoGeometry() {
  const g = new THREE.CapsuleGeometry(0.155, 0.30, 4, 12);
  g.scale(1.06, 1.0, 0.64);
  return tint(g, new THREE.Color(1, 1, 1));
}

/**
 * 一条腿：大腿小腿合成一根胶囊，底端加一只鞋。
 * 髋关节在世界 0.90m 处，所以腿要一直做到地面（约 -0.87），
 * 不然行人会悬在半空、只剩两截断腿。
 */
function legGeometryWithShoe() {
  const HI = 0.90;                    // 髋关节高度
  const legLen = 0.66;                // 胶囊直段
  const r = 0.062;
  const half = legLen / 2 + r;        // 胶囊总高的一半

  const leg = new THREE.CapsuleGeometry(r, legLen, 4, 8);
  leg.translate(0, -half, 0);         // 顶端对齐关节
  tint(leg, new THREE.Color(1, 1, 1));

  const ankleY = -HI + 0.085;         // 脚踝离地 8.5cm
  const shoe = new THREE.BoxGeometry(0.10, 0.075, 0.215);
  shoe.translate(0, ankleY - 0.015, 0.035);
  tint(shoe, new THREE.Color('#e9e7e1'));

  const sole = new THREE.BoxGeometry(0.105, 0.03, 0.225);
  sole.translate(0, ankleY - 0.055, 0.038);
  tint(sole, new THREE.Color('#b9b4a8'));

  return mergeGeometries([leg, shoe, sole]);
}

function limbGeometry(r, len) {
  const g = new THREE.CapsuleGeometry(r, len, 4, 8);
  return tint(g, new THREE.Color(1, 1, 1));
}

/** 沿着道路来回走的行人 */
export class Crowd {
  constructor(scene, roads, count = 28, ground = null) {
    this.ground = ground;   // 传 Heights 更好：能把人行道高度也算进去
    this.count = count;
    this.paths = [];
    for (const r of roads) {
      // 行人只走真正的人行系统：不再沿机动车道中心线走，避免穿出马路边界。
      // service/ residential/unclassified 是车行道，不作为人行路径。
      if (!['footway', 'pedestrian', 'path', 'cycleway', 'steps'].includes(r.k)) continue;
      if (r.p.length < 3) continue;
      let len = 0;
      const cum = [0];
      for (let i = 1; i < r.p.length; i++) {
        len += Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]);
        cum.push(len);
      }
      if (len < 60) continue;
      // 只在校园范围内活动，别把人撒到几十公里外的省道上
      const mid = r.p[Math.floor(r.p.length / 2)];
      if (Math.abs(mid[0]) > 1000 || Math.abs(mid[1]) > 1100) continue;
      // 路段如果和机动车道中心线重叠太多，直接不用；只保留真正的人行道/广场线。
      const samples = r.p.filter((_, j) => j % Math.max(1, Math.floor(r.p.length / 5)) === 0);
      const nearCar = samples.some(([x, z]) => roads.some(car =>
        ['residential', 'unclassified', 'service', 'tertiary', 'secondary'].includes(car.k) &&
        car.p.some(q => Math.hypot(q[0] - x, q[1] - z) < 3.0)
      ));
      if (nearCar && r.k !== 'pedestrian') continue;
      this.paths.push({ p: r.p, cum, len });
    }

    const headG = headGeometry();
    const torsoG = torsoGeometry();
    // 胶囊默认中心在原点，往下挪半个长度，让关节在顶部
    const legG = legGeometryWithShoe();
    const armG = limbGeometry(0.048, 0.34);
    armG.translate(0, -0.25, 0);

    const matV = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    const matPart = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });

    this.head = new THREE.InstancedMesh(headG, matV, count);
    this.torso = new THREE.InstancedMesh(torsoG, matPart, count);
    this.legL = new THREE.InstancedMesh(legG, matPart, count);
    this.legR = new THREE.InstancedMesh(legG, matPart, count);
    this.armL = new THREE.InstancedMesh(armG, matPart, count);
    this.armR = new THREE.InstancedMesh(armG, matPart, count);

    for (const m of [this.head, this.torso, this.legL, this.legR, this.armL, this.armR]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      scene.add(m);
    }

    // 上身用衣服颜色，腿用牛仔色，头/手用肤色
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      c.set(SHIRT_COLORS[i % SHIRT_COLORS.length]);
      this.torso.setColorAt(i, c);
      this.legL.setColorAt(i, JEANS);
      this.legR.setColorAt(i, JEANS);
      this.armL.setColorAt(i, SKIN);
      this.armR.setColorAt(i, SKIN);
    }
    this.torso.instanceColor.needsUpdate = true;
    this.legL.instanceColor.needsUpdate = true;
    this.legR.instanceColor.needsUpdate = true;
    this.armL.instanceColor.needsUpdate = true;
    this.armR.instanceColor.needsUpdate = true;

    this.agents = [];
    for (let i = 0; i < count; i++) {
      if (!this.paths.length) break;
      const path = this.paths[(i * 7) % this.paths.length];
      this.agents.push({
        path,
        s: Math.random() * path.len,
        dir: Math.random() < 0.5 ? 1 : -1,
        speed: 1.05 + Math.random() * 0.55,
        phase: Math.random() * Math.PI * 2,
        pause: 0,
        yaw: 0,
      });
    }

    this._m = new THREE.Matrix4();
    this._a = new THREE.Matrix4();
    this._b = new THREE.Matrix4();
    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._sc = new THREE.Vector3(1, 1, 1);
    this.update(0);
  }

  // 沿折线取距离 s 处的点和方向
  sample(path, s) {
    const cum = path.cum;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    const a = path.p[i - 1], b = path.p[i];
    return {
      x: a[0] + (b[0] - a[0]) * t,
      z: a[1] + (b[1] - a[1]) * t,
      dx: b[0] - a[0],
      dz: b[1] - a[1],
    };
  }

  update(dt) {
    const m = this._m, a = this._a, b = this._b;

    for (let i = 0; i < this.agents.length; i++) {
      const ag = this.agents[i];

      if (ag.pause > 0) {
        ag.pause -= dt;
      } else {
        ag.s += ag.speed * ag.dir * dt;
        if (ag.s > ag.path.len) { ag.s = ag.path.len; ag.dir = -1; }
        if (ag.s < 0) { ag.s = 0; ag.dir = 1; }
        ag.phase += dt * (3.0 + ag.speed * 1.4);
        if (Math.random() < 0.0015) ag.pause = 1 + Math.random() * 3;
      }

      const p = this.sample(ag.path, ag.s);
      // 道路几何点是中心线；把人放到步道的侧带内，避免站到机动车道上
      const targetYaw = Math.atan2(p.dx * ag.dir, p.dz * ag.dir);
      let d = targetYaw - ag.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      ag.yaw += d * Math.min(1, 6 * dt);

      const swing = ag.pause > 0 ? 0 : Math.sin(ag.phase) * 0.45;
      const bob = ag.pause > 0 ? 0 : Math.abs(Math.sin(ag.phase)) * 0.02;

      // 根矩阵
      const gh = this.ground ? this.ground.sample(p.x, p.z) : 0;
      m.makeRotationY(ag.yaw);
      m.setPosition(p.x, gh + bob, p.z);

      // 躯干
      a.makeTranslation(0, 1.16, 0);
      b.copy(m).multiply(a);
      this.torso.setMatrixAt(i, b);

      // 头
      a.makeTranslation(0, 1.62, 0);
      b.copy(m).multiply(a);
      this.head.setMatrixAt(i, b);

      // 腿
      for (const [mesh, side, sgn] of [[this.legL, -1, 1], [this.legR, 1, -1]]) {
        a.makeTranslation(side * 0.085, 0.90, 0);
        b.copy(m).multiply(a);
        a.makeRotationX(swing * sgn);
        b.multiply(a);
        mesh.setMatrixAt(i, b);
      }

      // 手臂（反相摆动）
      for (const [mesh, side, sgn] of [[this.armL, -1, -1], [this.armR, 1, 1]]) {
        a.makeTranslation(side * 0.205, 1.40, 0);
        b.copy(m).multiply(a);
        a.makeRotationX(swing * sgn * 0.8);
        b.multiply(a);
        mesh.setMatrixAt(i, b);
      }
    }

    for (const mesh of [this.head, this.torso, this.legL, this.legR, this.armL, this.armR]) {
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}