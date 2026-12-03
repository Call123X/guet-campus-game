// 真实地形：从 data/terrain.bin（DEM 高度网格）生成起伏地面，并提供高度采样
import * as THREE from 'three';

export class Terrain {
  constructor(meta, buffer) {
    this.step = meta.step;
    this.half = meta.half;
    this.count = meta.count;
    this.ref = meta.ref_elevation;
    this.data = new Int16Array(buffer);
    this.mesh = null;
  }

  /** 采样地形高度（米，相对参考高程）——直接走三角插值，和网格面严格一致 */
  sample(x, z) {
    return this.sampleTri(x, z);
  }

  /**
   * 三角形插值（和网格实际的面完全一致）。
   * PlaneGeometry 每个格子被一条对角线切成两个三角形，双线性采样会和网格面差
   * 最多 0.25m，路面、人行道这些薄层就会陷进去或者浮起来 —— 这里必须用三角插值。
   */
  sampleTri(x, z) {
    const n = this.count, s = this.step, d = this.data;
    const fx = (x + this.half) / s;
    const fz = (z + this.half) / s;
    let ix = Math.floor(fx), iz = Math.floor(fz);
    let tx = fx - ix, tz = fz - iz;
    if (ix < 0) { ix = 0; tx = 0; }
    if (iz < 0) { iz = 0; tz = 0; }
    if (ix > n - 2) { ix = n - 2; tx = 1; }
    if (iz > n - 2) { iz = n - 2; tz = 1; }
    const ix1 = ix + 1, iz1 = iz + 1;
    const h00 = d[iz * n + ix], h10 = d[iz * n + ix1];
    const h01 = d[iz1 * n + ix], h11 = d[iz1 * n + ix1];
    if (tx + tz <= 1) return h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    return h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
  }

  /** 坡度（0 = 平，1 ≈ 45°） */
  slope(x, z) {
    const d = 8;
    const hx = this.sample(x + d, z) - this.sample(x - d, z);
    const hz = this.sample(x, z + d) - this.sample(x, z - d);
    return Math.min(1, Math.hypot(hx, hz) / (2 * d));
  }

  buildMesh(tex) {
    const n = this.count;
    const s = this.step;
    const half = this.half;
    const geo = new THREE.PlaneGeometry(half * 2, half * 2, n - 1, n - 1);
    geo.rotateX(-Math.PI / 2);          // 变成 xz 平面，y 朝上

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const col = new THREE.Color();

    // 顶点顺序：PlaneGeometry 沿 x 递增，z 从 -half 到 +half
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = this.sample(x, z);
      pos.setY(i, h);

      // 按高度和坡度上色：低处草绿 → 高处枯黄 → 陡坡露岩
      const sl = this.slope(x, z);
      // 顶点色是乘在草地贴图上的，所以要接近白色，只做"偏黄/偏灰"的微调，
      // 否则 0.3 左右的顶点色乘上贴图会黑成一片
      const t = Math.min(1, Math.max(0, (h - 20) / 260));
      col.setRGB(
        0.98 + t * 0.10 - sl * 0.14,
        0.99 - t * 0.05 - sl * 0.10,
        0.93 - t * 0.26 + sl * 0.04
      );
      // 一点点噪声，避免大片死色
      const nz = (Math.sin(x * 0.07 + z * 0.11) + Math.sin(x * 0.021 - z * 0.017)) * 0.03;
      colors[i * 3] = Math.max(0, Math.min(1, col.r + nz));
      colors[i * 3 + 1] = Math.max(0, Math.min(1, col.g + nz));
      colors[i * 3 + 2] = Math.max(0, Math.min(1, col.b + nz));
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const map = tex.grass.clone();
    map.needsUpdate = true;
    map.repeat.set(1 / 8, 1 / 8);
    const mat = new THREE.MeshStandardMaterial({
      map,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0,
      // 把地形在深度上往后推一点，压在它上面的路面/人行道就不会 z-fighting
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'terrain';
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.mesh = mesh;
    return mesh;
  }
}

/**
 * 挖湖：水面必须是水平的，但地形是平的甚至略高，直接铺一块水面只会变成"地上有水渍"。
 * 所以把湖底挖下去，并沿着穿湖的道路抬出一条堤/桥面。
 */
export function carveLakes(terrain, waterPolys, roads) {
  const n = terrain.count, step = terrain.step, half = terrain.half;
  const d = terrain.data;
  // 只有桥所在的那条路当桥面；不能把所有路都抬一遍，否则湖面会被切成沿路的水沟
  const allSegs = [];
  for (const r of roads) {
    if (r.k === 'river') continue;
    for (let i = 1; i < r.p.length; i++) allSegs.push([r.p[i - 1][0], r.p[i - 1][1], r.p[i][0], r.p[i][1]]);
  }
  const segsOf = (poly) => {
    const out = [];
    for (let i = 1; i < poly.length; i++) {
      out.push([poly[i - 1][0], poly[i - 1][1], poly[i][0], poly[i][1]]);
    }
    return out;
  };
  const segDist = (px, pz, ax, az, bx, bz) => {
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
  };
  const inPoly = (x, z, pts) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
    return inside;
  };

  const levels = new Map();

  for (const w of waterPolys) {
    if (w.k === 'island') continue;
    const pts = w.p;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    // 水位：取这片区域高程的 35% 分位，比平均低一点
    const hs = [];
    for (let z = minZ; z <= maxZ; z += step) for (let x = minX; x <= maxX; x += step) {
      if (inPoly(x, z, pts)) hs.push(terrain.sample(x, z));
    }
    if (!hs.length) continue;
    hs.sort((a, b) => a - b);
    const level = hs[Math.floor(hs.length * 0.35)] + 0.15;
    w.level = level;
    if (w.manual) levels.set(w.manual, level);

    const deckSegs = w.deck ? segsOf(w.deck) : [];
    // 网格 15m 一格，格子中心可能离栈道十几米，所以走廊要放宽到半个格子的对角线
    const cutHalf = Math.max((w.deckW || 0), 8) / 2 + 11;
    const DEPTH = 1.8, DECK = 1.25;   // 桥面要明显高出水面

    const ix0 = Math.max(0, Math.floor((minX + half) / step) - 1);
    const ix1 = Math.min(n - 1, Math.ceil((maxX + half) / step) + 1);
    const iz0 = Math.max(0, Math.floor((minZ + half) / step) - 1);
    const iz1 = Math.min(n - 1, Math.ceil((maxZ + half) / step) + 1);

    for (let iz = iz0; iz <= iz1; iz++) {
      const z = -half + iz * step;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = -half + ix * step;
        if (!inPoly(x, z, pts)) continue;
        let inHole = false;
        if (w.holes) {
          for (const h of w.holes) if (inPoly(x, z, h)) { inHole = true; break; }
        }
        const i = iz * n + ix;
        // 湖心岛也一起挖下去：岛的可见表面由 world.js 用真实多边形单独建，
        // 靠抬地形网格的话 15m 一格会把 35m 的圆岛拉成 3x3 的方块
        d[i] = Math.round(Math.min(d[i], level - DEPTH));
        if (inHole) d[i] = Math.round(Math.min(d[i], level - DEPTH));
      }
    }
  }
  // 湖心小岛：把地形抬到水面之上
  for (const w of waterPolys) {
    if (w.k !== 'island') continue;
    const level = levels.get(w.manual) ?? 0;
    const pts = w.p;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const ix0 = Math.max(0, Math.floor((minX + half) / step) - 1);
    const ix1 = Math.min(n - 1, Math.ceil((maxX + half) / step) + 1);
    const iz0 = Math.max(0, Math.floor((minZ + half) / step) - 1);
    const iz1 = Math.min(n - 1, Math.ceil((maxZ + half) / step) + 1);
    for (let iz = iz0; iz <= iz1; iz++) {
      const z = -half + iz * step;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = -half + ix * step;
        if (!inPoly(x, z, pts)) continue;
        const i = iz * n + ix;
        d[i] = Math.round(Math.max(d[i], level + 0.5));
      }
    }
  }

  terrain.mesh = null;
  return terrain;
}

export async function loadTerrain(base = './data/') {
  const v = '?v=' + Date.now();
  const meta = await (await fetch(base + 'terrain.json' + v)).json();
  const buf = await (await fetch(base + 'terrain.bin' + v)).arrayBuffer();
  return new Terrain(meta, buf);
}