// 花江校区图书馆：照片线索驱动的纯几何模型，无照片贴图/ billboard。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function material(color, roughness = 0.8, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function addBox(group, w, h, d, x, y, z, mat, name = '') {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function footprintShape(points, cx, cz, scale = 1) {
  const shape = new THREE.Shape();
  shape.moveTo((points[0][0] - cx) * scale, -(points[0][1] - cz) * scale);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo((points[i][0] - cx) * scale, -(points[i][1] - cz) * scale);
  }
  shape.closePath();
  return shape;
}

function footprintGeometry(points, cx, cz, scale = 1) {
  const geometry = new THREE.ShapeGeometry(footprintShape(points, cx, cz, scale));
  // Shape coordinates were authored as (world X, -world Z); place this flat cap in XZ.
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function footprintFace(points, cx, cz, y, scale, material) {
  const mesh = new THREE.Mesh(footprintGeometry(points, cx, cz, scale), material);
  mesh.position.set(cx, y, cz);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

function footprintShell(points, cx, cz, y0, height, scale, wallMaterial, roofMaterial, group) {
  const wallGeometry = new THREE.BufferGeometry();
  const pos = [], normal = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    const ax = cx + (a[0] - cx) * scale, az = cz + (a[1] - cz) * scale;
    const bx = cx + (b[0] - cx) * scale, bz = cz + (b[1] - cz) * scale;
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    // quad split into two triangles; outward normal from polygon winding
    pos.push(ax,y0,az, bx,y0,bz, bx,y0+height,bz, ax,y0,az, bx,y0+height,bz, ax,y0+height,az);
    for (let k=0;k<6;k++) normal.push(nx,0,nz);
  }
  wallGeometry.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
  wallGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal,3));
  const walls = new THREE.Mesh(wallGeometry, wallMaterial);
  walls.name = 'library-c-shaped-walls';
  walls.castShadow = walls.receiveShadow = true;
  group.add(walls);
  const roof = new THREE.Mesh(footprintGeometry(points,cx,cz,scale), roofMaterial);
  roof.position.set(cx, y0 + height, cz);
  roof.name = 'library-floor-roof';
  roof.receiveShadow = true;
  group.add(roof);
}

/**
 * 建模依据：用户给的图书馆航拍、入口照片及 OSM 脚印。
 * 公开图片可见低层数的浅色长体量、C形/开口庭院式脚印、深色窗带、
 * 东侧入口的玻璃门与宽阔浅色台阶；未把原始照片当材质使用。
 * 层数与细部尺寸是按图片比例和 OSM 脚印作的近似，不等同测绘成果。
 */
export function buildLibrary(data) {
  const bd = data.buildings.find(b => b.library_photo || b.n === '花江校区图书馆');
  if (!bd) return null;

  const points = bd.p;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const W = maxX - minX;
  const D = maxZ - minZ;
  const floors = 4;
  const floorH = 3.8;
  const H = floors * floorH;
  const door = bd.door ? [bd.door[0], bd.door[1]] : [maxX + 0.3, cz];

  const group = new THREE.Group();
  group.name = 'guet-library';
  group.userData = { label: '花江校区图书馆', floors, source: 'user-library-photos', geometryOnly: true, entrance: door };

  const wall = material('#d8d6d0', 0.9);
  const trim = material('#bcbab4', 0.82);
  const roof = material('#94958f', 0.95);
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#344954', roughness: 0.2, metalness: 0.14,
    clearcoat: 0.68, clearcoatRoughness: 0.18,
  });
  const darkGlass = new THREE.MeshStandardMaterial({ color: '#263b46', roughness: 0.18, metalness: 0.12 });

  // 四层由真实 C 形轮廓围墙 + 面片楼板构成；ShapeGeometry只做薄平面，不用挤出实体填塞开口。
  const floorMat = material('#c7c4bc', 0.92);
  for (let floor = 0; floor < floors; floor++) {
    const scale = floor >= 3 ? 0.965 : 1.0;
    footprintShell(points, cx, cz, floor * floorH, floorH - 0.08, scale, wall, trim, group);
    const slab = footprintFace(points, cx, cz, floor * floorH + floorH - 0.07, scale, floorMat);
    slab.name = `library-floor-slab-${floor + 1}`;
    group.add(slab);
  }

  // 东侧长主翼采用连续深色玻璃窗带，细分出窗格与楼层横框。
  const eastX = maxX + 0.07;
  const bandStart = minZ + 4.2;
  const bandEnd = maxZ - 4.2;
  const bandLen = Math.max(20, bandEnd - bandStart);
  const bandHeight = 1.22;
  for (let floor = 0; floor < floors; floor++) {
    const y = floor * floorH + 2.05;
    addBox(group, 0.10, bandHeight, bandLen, eastX, y, (bandStart + bandEnd) / 2, glass, `library-east-glass-${floor + 1}`);
    // 竖向铝框
    const bays = Math.floor(bandLen / 3.25);
    for (let i = 0; i <= bays; i++) {
      const z = bandStart + i * bandLen / bays;
      addBox(group, 0.16, bandHeight + 0.14, 0.075, eastX + 0.015, y, z, trim);
    }
  }

  // 南北两翼的重复窗洞以独立几何表现，东立面仍然是连续窗带。
  for (let floor = 0; floor < floors; floor++) {
    const y = floor * floorH + 2.1;
    const zN = minZ + 0.04, zS = maxZ - 0.04;
    const count = Math.max(5, Math.floor(W / 5.6));
    for (let i = 0; i < count; i++) {
      const x = minX + 4 + (W - 8) * (i + 0.5) / count;
      addBox(group, 2.6, 1.15, 0.10, x, y, zN, darkGlass);
      addBox(group, 2.6, 1.15, 0.10, x, y, zS, darkGlass);
      addBox(group, 0.08, 1.25, 0.14, x - 1.34, y, zN, trim);
      addBox(group, 0.08, 1.25, 0.14, x + 1.34, y, zN, trim);
      addBox(group, 0.08, 1.25, 0.14, x - 1.34, y, zS, trim);
      addBox(group, 0.08, 1.25, 0.14, x + 1.34, y, zS, trim);
    }
  }

  // Roof parapet and two low service/lightwell blocks, leaving most of the roof flat.
  const parapetH = 0.78;
  addBox(group, W, parapetH, 0.28, cx, H + parapetH / 2, minZ + 0.14, trim);
  addBox(group, W, parapetH, 0.28, cx, H + parapetH / 2, maxZ - 0.14, trim);
  addBox(group, 0.28, parapetH, D, minX + 0.14, H + parapetH / 2, cz, trim);
  addBox(group, 0.28, parapetH, D, maxX - 0.14, H + parapetH / 2, cz, trim);
  addBox(group, W * 0.22, 1.35, D * 0.2, cx - W * 0.2, H + 0.68, cz - D * 0.08, roof);
  addBox(group, W * 0.15, 0.72, D * 0.13, cx + W * 0.19, H + 0.36, cz + D * 0.12, trim);

  // Main entrance is on the east side facing Yingbin Road: double doors, portal frame and canopy.
  const entranceW = Math.min(14, D * 0.28);
  const entranceZ = door[1];
  addBox(group, 0.11, 4.7, entranceW, eastX + 0.10, 2.42, entranceZ, glass, 'library-entrance-glazing');
  addBox(group, 0.10, 3.4, entranceW * 0.24, eastX + 0.18, 1.78, entranceZ - entranceW * 0.25, darkGlass);
  addBox(group, 0.10, 3.4, entranceW * 0.24, eastX + 0.18, 1.78, entranceZ + entranceW * 0.25, darkGlass);
  addBox(group, 4.4, 0.38, entranceW + 4.0, eastX + 2.0, 5.1, entranceZ, trim, 'library-entrance-canopy');
  addBox(group, 0.65, 5.2, 0.65, eastX + 0.2, 2.6, entranceZ - entranceW * 0.43, trim);
  addBox(group, 0.65, 5.2, 0.65, eastX + 0.2, 2.6, entranceZ + entranceW * 0.43, trim);

  // Wide shallow exterior stair apron is actual repeated geometry, not a photo overlay.
  const stairMat = material('#cbc8c0', 0.92);
  const stairW = Math.min(54, W * 0.68);
  const stairDepth = 12.5;
  const steps = 12;
  for (let i = 0; i < steps; i++) {
    const run = stairDepth / steps;
    const rise = 0.12;
    const y = 0.05 + i * rise;
    addBox(group, stairW + i * 0.32, 0.13, run + 0.06,
      eastX + 0.6 + (steps - i - 1) * 0.38, y,
      entranceZ - stairDepth / 2 + run * (i + 0.5), stairMat, `library-step-${i + 1}`);
  }

  group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}
