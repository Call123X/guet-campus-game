// 室内：进楼之后把玩家传送到一个"室内单元"，按楼的名字生成走廊 + 教室
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// 室内单元放在 12km 地面之外的地方，免得那块巨大的地面在深度上跟室内地板打架
export const CELL_ORIGIN = new THREE.Vector3(20000, 0, 20000);

class Builder {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; }
  tri(a, b, c, ua, ub, uc, col, nrm) {
    const [nx, ny, nz] = nrm;
    for (const [v, uv] of [[a, ua], [b, ub], [c, uc]]) {
      this.p.push(v[0], v[1], v[2]);
      this.n.push(nx, ny, nz);
      this.u.push(uv[0], uv[1]);
      this.c.push(col.r, col.g, col.b);
    }
  }
  quad(a, b, c, d, ua, ub, uc, ud, col, nrm) {
    this.tri(a, b, c, ua, ub, uc, col, nrm);
    this.tri(a, c, d, ua, uc, ud, col, nrm);
  }
  box(x0, y0, z0, x1, y1, z1, col) {
    const V = (x, y, z) => [x, y, z];
    // 六个面，法线朝外
    this.quad(V(x0, y1, z0), V(x1, y1, z0), V(x1, y1, z1), V(x0, y1, z1), [0, 0], [1, 0], [1, 1], [0, 1], col, [0, 1, 0]);
    this.quad(V(x0, y0, z1), V(x1, y0, z1), V(x1, y0, z0), V(x0, y0, z0), [0, 0], [1, 0], [1, 1], [0, 1], col, [0, -1, 0]);
    this.quad(V(x1, y0, z0), V(x1, y1, z0), V(x1, y1, z1), V(x1, y0, z1), [0, 0], [0, 1], [1, 1], [1, 0], col, [1, 0, 0]);
    this.quad(V(x0, y0, z1), V(x0, y1, z1), V(x0, y1, z0), V(x0, y0, z0), [0, 0], [0, 1], [1, 1], [1, 0], col, [-1, 0, 0]);
    this.quad(V(x0, y0, z1), V(x1, y0, z1), V(x1, y1, z1), V(x0, y1, z1), [0, 0], [1, 0], [1, 1], [0, 1], col, [0, 0, 1]);
    this.quad(V(x1, y0, z0), V(x0, y0, z0), V(x0, y1, z0), V(x1, y1, z0), [0, 0], [1, 0], [1, 1], [0, 1], col, [0, 0, -1]);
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

function rectCollider(cx, cz, w, d, h = 3.4) {
  return {
    p: [[cx - w / 2, cz - d / 2], [cx + w / 2, cz - d / 2], [cx + w / 2, cz + d / 2], [cx - w / 2, cz + d / 2]],
    h,
    minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2,
  };
}

/**
 * 生成一层楼的室内：中间走廊，两侧教室，尽头楼梯间。
 * 尺寸尽量贴合这栋楼的轮廓，但不照搬（室内是示意，不是测绘）。
 */
export function createInterior(building, tex) {
  const pts = building.p;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const rawW = maxX - minX, rawD = maxZ - minZ;
  const L = Math.max(26, Math.min(58, Math.max(rawW, rawD) * 0.92));
  const D = Math.max(12, Math.min(17, Math.min(rawW, rawD) * 0.95));
  const H = 3.5;
  const CW = 3.2;                    // 走廊宽
  const roomDepth = (D - CW) / 2;

  const group = new THREE.Group();
  group.position.copy(CELL_ORIGIN);

  const colliders = [];
  const wallCol = new THREE.Color('#e9e6df');
  const deskCol = new THREE.Color('#c9a87c');
  const chairCol = new THREE.Color('#7d8a94');
  const darkCol = new THREE.Color('#2f3a40');

  /* 地面 / 天花 */
  const shell = new Builder();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(D, L),
    new THREE.MeshStandardMaterial({
      map: (() => { const t = tex.paver.clone(); t.needsUpdate = true; t.repeat.set(D / 2.2, L / 2.2); return t; })(),
      roughness: 0.8, metalness: 0, color: 0xbfbcb4,
      // 底下的草地是一整块 12km 的大平面，深度插值误差会让它盖住地面，得往回拉一点
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12,
      depthWrite: true,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.02;
  floor.receiveShadow = true;
  group.add(floor);

  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(D, L),
    new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.95 })
  );
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  group.add(ceil);

  /* 外墙 */
  const t = 0.35;
  shell.box(-D / 2 - t, 0, -L / 2 - t, -D / 2, H, L / 2 + t, wallCol);
  shell.box(D / 2, 0, -L / 2 - t, D / 2 + t, H, L / 2 + t, wallCol);
  shell.box(-D / 2 - t, 0, -L / 2 - t, D / 2 + t, H, -L / 2, wallCol);
  // 南端留出入口
  shell.box(-D / 2 - t, 0, L / 2, -1.2, H, L / 2 + t, wallCol);
  shell.box(1.2, 0, L / 2, D / 2 + t, H, L / 2 + t, wallCol);
  shell.box(-1.2, 2.4, L / 2, 1.2, H, L / 2 + t, wallCol);

  colliders.push(
    rectCollider(-D / 2 - t / 2, 0, t, L + t * 2),
    rectCollider(D / 2 + t / 2, 0, t, L + t * 2),
    rectCollider(0, -L / 2 - t / 2, D + t * 2, t),
  );

  /* 走廊两侧的墙，每 7m 留一个门洞 */
  const roomCount = Math.max(3, Math.round(L / 8));
  const step = L / roomCount;
  for (const side of [-1, 1]) {
    const wx = side * (CW / 2);
    for (let i = 0; i < roomCount; i++) {
      const z0 = -L / 2 + i * step;
      const z1 = z0 + step;
      const doorW = 1.3;
      const dz0 = z0 + step * 0.5 - doorW / 2;
      const dz1 = z0 + step * 0.5 + doorW / 2;
      shell.box(wx - 0.12, 0, z0, wx + 0.12, H, dz0, wallCol);
      shell.box(wx - 0.12, 2.2, dz0, wx + 0.12, H, dz1, wallCol);   // 门楣
      shell.box(wx - 0.12, 0, dz1, wx + 0.12, H, z1, wallCol);
      colliders.push(rectCollider(wx, (z0 + dz0) / 2, 0.24, dz0 - z0));
      colliders.push(rectCollider(wx, (dz1 + z1) / 2, 0.24, z1 - dz1));

      // 教室之间的隔墙
      if (i > 0) {
        shell.box(side > 0 ? CW / 2 : -D / 2, 0, z0 - 0.1, side > 0 ? D / 2 : -CW / 2, H, z0 + 0.1, wallCol);
        const cxc = side * (CW / 2 + roomDepth / 2);
        colliders.push(rectCollider(cxc, z0, roomDepth, 0.2));
      }
    }
  }

  const shellMesh = new THREE.Mesh(shell.build(), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.92, metalness: 0,
  }));
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  group.add(shellMesh);

  /* 课桌 + 椅子 + 黑板 */
  const furn = new Builder();
  const boardCol = new THREE.Color('#20362e');
  for (const side of [-1, 1]) {
    for (let i = 0; i < roomCount; i++) {
      const zc = -L / 2 + i * step + step / 2;
      const xc = side * (CW / 2 + roomDepth / 2);
      // 黑板挂在靠走廊那面墙
      const bx = side * (CW / 2 + 0.05);
      furn.quad(
        [bx, 0.9, zc - 1.8], [bx, 0.9, zc + 1.8], [bx, 2.0, zc + 1.8], [bx, 2.0, zc - 1.8],
        [0, 0], [1, 0], [1, 1], [0, 1], boardCol, [-side, 0, 0]
      );
      // 4×3 张桌子
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const dx = xc + side * (0.9 + r * 1.05);
          const dz = zc - 1.9 + c * 1.35;
          furn.box(dx - 0.32, 0.72, dz - 0.22, dx + 0.32, 0.78, dz + 0.22, deskCol);
          furn.box(dx - 0.30, 0.0, dz - 0.20, dx - 0.26, 0.72, dz - 0.16, darkCol);
          furn.box(dx + 0.26, 0.0, dz - 0.20, dx + 0.30, 0.72, dz - 0.16, darkCol);
          // 椅子
          furn.box(dx - 0.2, 0.44, dz + 0.42, dx + 0.2, 0.5, dz + 0.78, chairCol);
          furn.box(dx - 0.2, 0.5, dz + 0.42, dx + 0.2, 0.95, dz + 0.46, chairCol);
        }
      }
    }
  }
  // 走廊尽头的楼梯间
  shell.box(-2.2, 0, -L / 2 + 0.4, 2.2, 0.15, -L / 2 + 4.2, darkCol);
  for (let i = 0; i < 6; i++) {
    furn.box(-2.0, 0, -L / 2 + 0.8 + i * 0.55, 2.0, 0.16 * (i + 1), -L / 2 + 1.25 + i * 0.55, new THREE.Color('#b9b5ac'));
  }

  const furnMesh = new THREE.Mesh(furn.build(), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.85, metalness: 0,
  }));
  furnMesh.castShadow = true;
  furnMesh.receiveShadow = true;
  group.add(furnMesh);

  /* 灯：吊顶灯带 + 几盏点光源 */
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0xfff2d8, emissiveIntensity: 1.6, roughness: 0.4,
  });
  const lampGeo = new THREE.PlaneGeometry(1.6, 1.2);
  const lamps = [];
  for (let i = 0; i < Math.floor(L / 6); i++) {
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(0, H - 0.04, -L / 2 + 3 + i * 6);
    group.add(lamp);
    lamps.push(lamp);
  }
  const light1 = new THREE.PointLight(0xfff0d6, 42, 22, 1.6);
  light1.position.set(0, H - 0.6, -L * 0.25);
  const light2 = new THREE.PointLight(0xfff0d6, 42, 22, 1.6);
  light2.position.set(0, H - 0.6, L * 0.25);
  group.add(light1, light2);

  /* 窗户：外墙上的一块亮面，假装能看到外面 */
  const winMat = new THREE.MeshBasicMaterial({ color: 0xcfe2f0 });
  for (const side of [-1, 1]) {
    for (let i = 0; i < roomCount; i++) {
      const zc = -L / 2 + i * step + step / 2;
      const w = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.6), winMat);
      w.position.set(side * (D / 2 - 0.02), 1.9, zc);
      w.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      group.add(w);
    }
  }

  // 碰撞体在本地坐标里建的，要挪到室内单元所在的位置
  const worldColliders = colliders.map(c => ({
    ...c,
    p: c.p.map(([x, z]) => [x + CELL_ORIGIN.x, z + CELL_ORIGIN.z]),
    minX: c.minX + CELL_ORIGIN.x, maxX: c.maxX + CELL_ORIGIN.x,
    minZ: c.minZ + CELL_ORIGIN.z, maxZ: c.maxZ + CELL_ORIGIN.z,
  }));

  return {
    group,
    colliders: worldColliders,
    spawn: { x: CELL_ORIGIN.x, z: CELL_ORIGIN.z + L / 2 - 7 },
    name: building.n || '教学楼',
    size: { L, D, rooms: roomCount * 2 },
  };
}