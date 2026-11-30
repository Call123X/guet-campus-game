// 几处能认出来的实景：相思湖的亭子、南门牌坊、田径场看台
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLibrary } from './library.js';

function tint(geo, c) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(w, h, d, x, y, z, col, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, col);
}

/* 六角亭：石台 + 六根柱子 + 六角攒尖顶 */
function pavilion(x, z, s = 1) {
  const parts = [];
  const stone = new THREE.Color('#b9b3a6');
  const red = new THREE.Color('#8c3a2e');
  const roof = new THREE.Color('#3d4148');

  const base = new THREE.CylinderGeometry(3.4 * s, 3.6 * s, 0.35, 6);
  base.translate(x, 0.17, z);
  parts.push(tint(base, stone));

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const cx = x + Math.cos(a) * 2.7 * s;
    const cz = z + Math.sin(a) * 2.7 * s;
    parts.push(box(0.32 * s, 3.0 * s, 0.32 * s, cx, 1.85 * s, cz, red));
  }

  // 檐口
  const eave = new THREE.CylinderGeometry(4.1 * s, 4.1 * s, 0.22 * s, 6);
  eave.translate(x, 3.35 * s, z);
  parts.push(tint(eave, red));

  // 攒尖顶
  const cone = new THREE.ConeGeometry(4.3 * s, 2.3 * s, 6);
  cone.translate(x, 4.6 * s, z);
  parts.push(tint(cone, roof));

  // 宝顶
  const top = new THREE.SphereGeometry(0.28 * s, 8, 6);
  top.translate(x, 5.9 * s, z);
  parts.push(tint(top, new THREE.Color('#c8a25a')));

  const geo = mergeGeometries(parts, false);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.75, metalness: 0, side: THREE.DoubleSide,
  }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}


/* 校训石：桂电校训「正德 厚学 笃行 致新」，南门内草坪上那块石头 */
function mottoStone(x, z, ry = 0) {
  const g = new THREE.Group();
  const rock = new THREE.Color('#8f8b82');
  const parts = [];
  // 主体：一块略歪的厚石板
  const body = new THREE.BoxGeometry(4.6, 2.1, 1.15);
  body.translate(0, 1.05, 0);
  parts.push(tint(body, rock));
  // 基座
  parts.push(box(5.4, 0.35, 1.7, 0, 0.17, 0, new THREE.Color('#75716a')));
  // 两侧矮石
  parts.push(box(0.8, 1.2, 1.0, -3.1, 0.6, 0, new THREE.Color('#7d7972')));
  parts.push(box(0.8, 1.2, 1.0, 3.1, 0.6, 0, new THREE.Color('#7d7972')));

  const mesh = new THREE.Mesh(mergeGeometries(parts, false), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, metalness: 0,
  }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  g.add(mesh);

  // 正面刻字
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 320;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#8b877e';
  ctx.fillRect(0, 0, c.width, c.height);
  // 石材质感：随机深浅斑点
  for (let i = 0; i < 2600; i++) {
    const a = Math.random() * 0.09;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`;
    ctx.fillRect(Math.random() * c.width, Math.random() * c.height, 2 + Math.random() * 5, 2 + Math.random() * 4);
  }
  ctx.fillStyle = '#7a1f18';
  ctx.font = '700 96px "STKaiti", "Kaiti SC", "PingFang SC", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('正德  厚学  笃行  致新', c.width / 2, c.height / 2 + 6);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;

  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(4.3, 1.34),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 })
  );
  face.position.set(0, 1.12, 0.59);
  g.add(face);

  g.position.set(x, 0, z);
  g.rotation.y = ry;
  g.name = 'motto-stone';
  return g;
}

/* 南门：两根门柱 + 横梁 + 校名牌 */
function gate(x, z, ry = 0, title = '桂林电子科技大学') {
  const g = new THREE.Group();
  const stone = new THREE.Color('#d8d3c8');
  const dark = new THREE.Color('#6e5a4a');

  const parts = [];
  for (const side of [-1, 1]) {
    parts.push(box(1.5, 7.2, 1.5, side * 7.2, 3.6, 0, stone));
    parts.push(box(1.9, 0.4, 1.9, side * 7.2, 0.2, 0, dark));
    parts.push(box(1.9, 0.4, 1.9, side * 7.2, 7.3, 0, dark));
  }
  parts.push(box(16.4, 1.1, 1.3, 0, 8.0, 0, dark));
  const stoneMesh = new THREE.Mesh(mergeGeometries(parts, false), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.85, metalness: 0,
  }));
  stoneMesh.castShadow = true;
  stoneMesh.receiveShadow = true;
  g.add(stoneMesh);

  // 校名牌
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#7a1f18';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = 'rgba(255,220,160,0.55)';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, c.width - 16, c.height - 16);
  ctx.fillStyle = '#f3d79a';
  ctx.font = '700 74px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, c.width / 2, c.height / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;

  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(11.6, 1.45),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.1 })
  );
  sign.position.set(0, 8.0, 0.68);
  g.add(sign);
  const sign2 = sign.clone();
  sign2.position.z = -0.68;
  sign2.rotation.y = Math.PI;
  g.add(sign2);

  // 门卫室
  const booth = box(3.2, 2.6, 3.0, 10.2, 1.3, 2.4, stone);
  const boothMesh = new THREE.Mesh(booth, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  boothMesh.castShadow = true;
  g.add(boothMesh);

  g.position.set(x, 0, z);
  g.rotation.y = ry;
  return g;
}

/* 田径场看台：几级台阶 + 顶棚 */
function stand(x, z, len = 60, ry = 0) {
  const parts = [];
  const conc = new THREE.Color('#cfc9bc');
  const seat = new THREE.Color('#3f7f8c');
  const rows = 6;
  for (let i = 0; i < rows; i++) {
    parts.push(box(len, 0.55, 1.1, 0, 0.28 + i * 0.55, i * 1.1, i % 2 ? conc : seat));
  }
  // 侧墙
  for (const s of [-1, 1]) {
    parts.push(box(0.6, 3.4, rows * 1.1, s * (len / 2 + 0.3), 1.7, rows * 0.55, conc));
  }
  const geo = mergeGeometries(parts, false);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  m.castShadow = true;
  m.receiveShadow = true;
  m.position.set(x, 0, z);
  m.rotation.y = ry;
  return m;
}

/* 球场灯：一根杆 + 四个灯 */
function floodlight(x, z, h = 12) {
  const parts = [];
  const pole = new THREE.CylinderGeometry(0.16, 0.22, h, 8);
  pole.translate(0, h / 2, 0);
  parts.push(tint(pole, new THREE.Color('#9aa0a6')));
  const head = new THREE.BoxGeometry(2.6, 0.9, 0.35);
  head.translate(0, h, 0.1);
  parts.push(tint(head, new THREE.Color('#3d4249')));
  const geo = mergeGeometries(parts, false);
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.6, metalness: 0.3,
    emissive: 0xfff2d0, emissiveIntensity: 0,
  }));
  m.position.set(x, 0, z);
  m.castShadow = true;
  return m;
}

/* 图书馆的实体模型单独维护，顶层由 library.js 按照片线索几何重建。 */
function libraryGeometry(data) { return buildLibrary(data); }

export function buildLandmarks(scene, data, terrain = null) {
  const group = new THREE.Group();
  group.name = 'landmarks';

  const lakes = data.water.filter(w => w.p.length > 6);
  const pickLake = (tx, tz) => {
    let best = null, bd = Infinity;
    for (const w of lakes) {
      const cx = w.p.reduce((s, p) => s + p[0], 0) / w.p.length;
      const cz = w.p.reduce((s, p) => s + p[1], 0) / w.p.length;
      const d = Math.hypot(cx - tx, cz - tz);
      if (d < bd) { bd = d; best = w; }
    }
    return best;
  };

  /* 相思湖：岸边一座六角亭 */
  const lake = pickLake(-66, 146);
  if (lake) {
    let best = null;
    for (let i = 0; i < lake.p.length; i++) {
      const [x, z] = lake.p[i];
      // 选东南岸边、离湖心有一定距离的点
      const score = (x - -66) + (z - 146);
      if (!best || score > best[0]) best = [score, x, z];
    }
    if (best) {
      const [, px, pz] = best;
      const cx = lake.p.reduce((s, p) => s + p[0], 0) / lake.p.length;
      const cz = lake.p.reduce((s, p) => s + p[1], 0) / lake.p.length;
      const dx = px - cx, dz = pz - cz;
      const l = Math.hypot(dx, dz) || 1;
      group.add(pavilion(px + (dx / l) * 7, pz + (dz / l) * 7, 1.0));
    }
  }

  /* 校训石：南门进来正对的草坪上 */
  group.add(mottoStone(301, 151, Math.PI * 0.02));

  /* 南门 */
  group.add(gate(270, 820, 0.06));

  /* 信科田径场：西侧看台 + 四角灯 */
  // 田径场在 OSM 里 sport=unknown（12 个点的那块），按标签"思齐湖运动区"定位
  const lab = (data.labels || []).find(l => l.n && l.n.includes('田径'));
  const tx = lab ? lab.x : 68, tz = lab ? lab.z : 682;
  let track = null, tbd = 1e9;
  for (const p of data.pitches) {
    const cx = p.p.reduce((s, q) => s + q[0], 0) / p.p.length;
    const cz = p.p.reduce((s, q) => s + q[1], 0) / p.p.length;
    const d = Math.hypot(cx - tx, cz - tz);
    if (d < tbd) { tbd = d; track = p; }
  }
  if (track && tbd > 120) track = null;
  if (track) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of track.p) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const w = maxX - minX, d = maxZ - minZ;
    group.add(stand(minX - 5, cz, d * 0.9, Math.PI / 2));
    group.add(floodlight(minX - 3, minZ - 3, 14));
    group.add(floodlight(minX - 3, maxZ + 3, 14));
    group.add(floodlight(maxX + 3, minZ - 3, 14));
    group.add(floodlight(maxX + 3, maxZ + 3, 14));
  }

  const library = libraryGeometry(data);
  if (library) group.add(library);

  // 这些地标都是按平面 y=0 摆的，接到真实地形上要各自抬高到脚下地面
  if (terrain) {
    group.updateMatrixWorld(true);
    for (const c of group.children) {
      const bb = new THREE.Box3().setFromObject(c);
      if (!isFinite(bb.min.x)) continue;
      const cx = (bb.min.x + bb.max.x) / 2;
      const cz = (bb.min.z + bb.max.z) / 2;
      c.position.y += terrain.sample(cx, cz);
    }
  }
  scene.add(group);
  return group;
}