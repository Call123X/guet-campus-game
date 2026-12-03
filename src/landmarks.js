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
/* ------------------------------------------------ 校门牌坊 */
/** 带文字的牌匾贴图：lines = [{text, size, color, weight}] */
function plateTexture(lines, opt = {}) {
  const W = opt.w || 1024, H = opt.h || 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = opt.bg || '#7d211a';
  g.fillRect(0, 0, W, H);
  if (opt.border !== false) {
    g.strokeStyle = opt.borderColor || 'rgba(240,205,140,0.65)';
    g.lineWidth = opt.borderWidth || 8;
    g.strokeRect(10, 10, W - 20, H - 20);
  }
  let y = 0;
  const total = lines.reduce((t, l) => t + l.size * 1.32, 0);
  y = (H - total) / 2;
  for (const l of lines) {
    g.fillStyle = l.color || '#f2d79c';
    g.font = `${l.weight || 700} ${l.size}px "PingFang SC","Microsoft YaHei",system-ui,sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(l.text, W / 2, y + l.size * 0.62);
    y += l.size * 1.32;
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** 校徽：六边形芯片 + 电路走线，中间 GUET */
function emblemTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);

  const cx = S / 2, cy = S / 2, R = S * 0.42;
  // 六边形底
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    const px = cx + Math.cos(a) * R, py = cy + Math.sin(a) * R;
    if (i) g.lineTo(px, py); else g.moveTo(px, py);
  }
  g.closePath();
  g.fillStyle = '#123a5e';
  g.fill();
  g.lineWidth = 10;
  g.strokeStyle = '#e8c877';
  g.stroke();

  // 电路走线（电子科技大学的特征）
  g.strokeStyle = 'rgba(120,205,255,0.85)';
  g.lineWidth = 5;
  g.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI / 4) * i + Math.PI / 8;
    const r0 = R * 0.42, r1 = R * 0.78;
    const x0 = cx + Math.cos(a) * r0, y0 = cy + Math.sin(a) * r0;
    const x1 = cx + Math.cos(a) * r1, y1 = cy + Math.sin(a) * r1;
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
    g.beginPath();
    g.arc(x1, y1, 7, 0, Math.PI * 2);
    g.fillStyle = '#8fe0ff';
    g.fill();
  }

  // 中心 GUET
  g.fillStyle = '#f4e3b6';
  g.font = '800 96px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('GUET', cx, cy + 4);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/**
 * 南门牌坊：两根方柱 + 横梁 + 校名牌 + 校徽 + 校训 + 两侧翼墙 + 夜景灯带。
 * 造型参考国内高校主校门的常见做法，加了电子科技大学的电路元素。
 */
function gate(x, z, ry = 0, title = '桂林电子科技大学') {
  const g = new THREE.Group();
  const stone = new THREE.Color('#ded8cc');
  const stoneDark = new THREE.Color('#b3ab9c');
  const stoneTrim = new THREE.Color('#cdc6b8');
  const parts = [];

  const SPAN = 8.4;         // 柱子中心到中线（总宽约 35m）
  const PIER_W = 2.3;       // 柱宽
  const PIER_H = 8.8;       // 柱高
  const BEAM_Y = 8.0;       // 横梁中心高
  const BEAM_H = 2.2;

  // ---------- 台基 ----------
  parts.push(box(SPAN * 2 + 9, 0.45, 6.4, 0, 0.22, 0, stoneDark));
  parts.push(box(SPAN * 2 + 7.4, 0.30, 5.6, 0, 0.60, 0, stoneTrim));

  // ---------- 两根主柱（三段收分 + 压顶） ----------
  for (const side of [-1, 1]) {
    const px = side * SPAN;
    parts.push(box(PIER_W + 1.0, 0.7, PIER_W + 1.0, px, 0.95, 0, stoneTrim));       // 柱础
    parts.push(box(PIER_W, PIER_H, PIER_W, px, PIER_H / 2 + 1.2, 0, stone));       // 柱身
    parts.push(box(PIER_W + 0.5, 0.45, PIER_W + 0.5, px, PIER_H + 1.35, 0, stoneTrim)); // 柱头
    parts.push(box(PIER_W + 1.0, 0.35, PIER_W + 1.0, px, PIER_H + 1.65, 0, stoneDark)); // 压顶
    // 柱身竖向凹槽（让柱子不那么素）
    for (let k = -1; k <= 1; k++) {
      parts.push(box(0.16, PIER_H - 1.4, 0.14, px + k * 0.72, PIER_H / 2 + 1.2, PIER_W / 2 + 0.02, stoneTrim));
    }
  }

  // ---------- 横梁 ----------
  parts.push(box(SPAN * 2 + PIER_W, BEAM_H, 2.2, 0, BEAM_Y, 0, stone));
  parts.push(box(SPAN * 2 + PIER_W + 0.6, 0.35, 2.7, 0, BEAM_Y + BEAM_H / 2 + 0.15, 0, stoneDark));  // 上檐
  parts.push(box(SPAN * 2 + PIER_W + 0.6, 0.30, 2.7, 0, BEAM_Y - BEAM_H / 2 - 0.12, 0, stoneDark));  // 下沿

  // ---------- 两侧翼墙 ----------
  for (const side of [-1, 1]) {
    const wx = side * (SPAN + 6.6);
    parts.push(box(4.6, 2.2, 1.2, wx, 1.7, 0, stone));
    parts.push(box(5.0, 0.26, 1.6, wx, 2.86, 0, stoneDark));
  }

  const stoneMesh = new THREE.Mesh(mergeGeometries(parts, false), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.82, metalness: 0,
  }));
  stoneMesh.castShadow = true;
  stoneMesh.receiveShadow = true;
  g.add(stoneMesh);

  // ---------- 校名牌（正反两面） ----------
  const nameTex = plateTexture([
    { text: title, size: 128, color: '#f6e2b0' },
    { text: 'GUILIN UNIVERSITY OF ELECTRONIC TECHNOLOGY', size: 40, color: '#dcc79a', weight: 500 },
  ], { w: 2048, h: 512, bg: '#7d211a' });

  const nameMat = new THREE.MeshStandardMaterial({ map: nameTex, roughness: 0.55, metalness: 0.05 });
  const plateW = 13.0, plateH = 3.3;
  for (const [zz, rot] of [[1.15, 0], [-1.15, Math.PI]]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(plateW, plateH), nameMat);
    p.position.set(0, BEAM_Y + 0.05, zz);
    p.rotation.y = rot;
    g.add(p);
  }

  // ---------- 校徽（横梁正中上方） ----------
  const embTex = emblemTexture();
  const embMat = new THREE.MeshStandardMaterial({
    map: embTex, transparent: true, roughness: 0.5, metalness: 0.1,
  });
  for (const [zz, rot] of [[1.12, 0], [-1.12, Math.PI]]) {
    const e = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 2.7), embMat);
    e.position.set(0, BEAM_Y + BEAM_H / 2 + 1.8, zz);
    e.rotation.y = rot;
    g.add(e);
  }

  // ---------- 校训（柱身内侧） ----------
  const mottoTex = plateTexture([
    { text: '正德厚学', size: 132, color: '#f2d79c' },
    { text: '笃行创新', size: 132, color: '#f2d79c' },
  ], { w: 512, h: 512, bg: '#6e1c16' });
  const mottoMat = new THREE.MeshStandardMaterial({ map: mottoTex, roughness: 0.7 });
  for (const side of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), mottoMat);
    m.position.set(side * SPAN, 4.2, 0.0);
    m.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    g.add(m);
  }

  // ---------- 夜景灯带（柱子两侧的竖直光带） ----------
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x2a3f52, emissive: 0x63c8ff, emissiveIntensity: 0.8, roughness: 0.4,
  });
  for (const side of [-1, 1]) {
    for (const dz of [-1.32, 1.32]) {
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.12, PIER_H - 1.6, 0.1), ledMat);
      led.position.set(side * SPAN, PIER_H / 2 + 1.2, dz);
      g.add(led);
    }
  }

  // ---------- 门卫室 ----------
  const booth = box(3.2, 2.6, 3.0, SPAN + 6.0, 1.3, 3.2, stone);
  const roofB = box(3.8, 0.26, 3.6, SPAN + 6.0, 2.74, 3.2, stoneDark);
  const boothMesh = new THREE.Mesh(mergeGeometries([booth, roofB], false),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  boothMesh.castShadow = true;
  boothMesh.receiveShadow = true;
  g.add(boothMesh);

  g.position.set(x, 0, z);
  g.rotation.y = ry;
  g.userData.ledMat = ledMat;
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

  /* 校门：位置和朝向都从数据里的 gate 标注取，不写死 */
  const gateLabels = (data.labels || []).filter(l => l.k === 'gate' && isFinite(l.x) && isFinite(l.z));
  for (const lb of gateLabels) {
    // 校门要横跨在道路上，所以朝向取最近那条路的走向
    let ux = 0, uz = 1, best = Infinity;
    for (const r of (data.roads || [])) {
      if (r.k === 'river' || !r.p || r.p.length < 2) continue;
      for (let i = 1; i < r.p.length; i++) {
        const a = r.p[i - 1], b = r.p[i];
        const dx = b[0] - a[0], dz = b[1] - a[1];
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((lb.x - a[0]) * dx + (lb.z - a[1]) * dz) / l2));
        const qx = a[0] + t * dx, qz = a[1] + t * dz;
        const dd = Math.hypot(lb.x - qx, lb.z - qz);
        if (dd < best) { best = dd; ux = dx / Math.sqrt(l2); uz = dz / Math.sqrt(l2); }
      }
    }
    // 本地 +Z 是通行方向，转过去让它贴着路走
    const ry = Math.atan2(ux, uz);
    const g2 = gate(lb.x, lb.z, ry, '桂林电子科技大学');
    g2.name = 'gate:' + (lb.n || '校门');
    group.add(g2);
  }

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