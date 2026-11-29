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

export async function loadTerrain(base = './data/') {
  const meta = await (await fetch(base + 'terrain.json')).json();
  const buf = await (await fetch(base + 'terrain.bin')).arrayBuffer();
  return new Terrain(meta, buf);
}