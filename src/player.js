// 角色、碰撞、第三人称相机
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const PLAYER_R = 0.42;
const GRAVITY = 26;
const WALK = 4.6;
const RUN = 9.2;
const JUMP = 8.4;
const RIDE = 9.6;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const FLY = 13.5;
const FLY_FAST = 30;

/* ------------------------------------------------------- 空间哈希 */
export class CollisionGrid {
  constructor(colliders, cell = 40) {
    this.cell = cell;
    this.map = new Map();
    this.colliders = colliders;
    colliders.forEach((c, i) => {
      const x0 = Math.floor((c.minX - 1) / cell), x1 = Math.floor((c.maxX + 1) / cell);
      const z0 = Math.floor((c.minZ - 1) / cell), z1 = Math.floor((c.maxZ + 1) / cell);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const k = x + ',' + z;
          let arr = this.map.get(k);
          if (!arr) this.map.set(k, (arr = []));
          arr.push(i);
        }
      }
    });
  }
  near(x, z) {
    const k = Math.floor(x / this.cell) + ',' + Math.floor(z / this.cell);
    const ids = this.map.get(k);
    if (!ids) return [];
    return ids.map(i => this.colliders[i]);
  }
}

function closestOnSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 === 0) return [ax, az];
  let t = ((px - ax) * dx + (pz - az) * dz) / l2;
  t = Math.max(0, Math.min(1, t));
  return [ax + t * dx, az + t * dz];
}

function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/* -------------------------------------------------------- 小人 */
// 布纹/牛仔纹理，程序化生成，不依赖外部图片
function fabricTexture(base, kind) {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, S, S);
  const img = g.getImageData(0, 0, S, S);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 16;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  if (kind === 'denim') {
    // 斜纹 + 洗白
    g.strokeStyle = 'rgba(255,255,255,0.07)';
    g.lineWidth = 1;
    for (let i = -S; i < S * 2; i += 3) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i + S, S); g.stroke();
    }
    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, 0, S, S * 0.25);
  } else if (kind === 'cotton') {
    g.strokeStyle = 'rgba(0,0,0,0.035)';
    g.lineWidth = 1;
    for (let i = 0; i < S; i += 2) {
      g.beginPath(); g.moveTo(i, 0); g.lineTo(i, S); g.stroke();
      g.beginPath(); g.moveTo(0, i); g.lineTo(S, i); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * 低模大学生：T恤 + 牛仔裤 + 球鞋 + 双肩包 + 短发。
 * 关节结构 hips → 腿(hip/knee) / 腰 → 手臂(shoulder/elbow) + 头
 * 面向 +z，脚底在 y=0，身高约 1.78m
 */
function makeCharacter() {
  const g = new THREE.Group();

  // 肤色偏暖，粗糙度低一点，像有血色的皮肤
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xe6b28c, roughness: 0.56, metalness: 0 });
  const shirtMat = new THREE.MeshStandardMaterial({ map: fabricTexture('#eef2f5', 'cotton'), color: 0xffffff, roughness: 0.92 });
  const denimMat = new THREE.MeshStandardMaterial({ map: fabricTexture('#42566f', 'denim'), color: 0xffffff, roughness: 0.95 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x1a1512, roughness: 0.46, metalness: 0.06 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.7 });
  const soleMat = new THREE.MeshStandardMaterial({ color: 0xc7c2b7, roughness: 0.88 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x2a2320, roughness: 0.35 });

  const HIP_Y = 0.90;
  const hips = new THREE.Group();
  hips.position.y = HIP_Y;
  g.add(hips);

  /* ---------------- 躯干：用旋转体做出胸-腰-胯的起伏，不用胶囊 ---------------- */
  const profile = [
    [0.000, 0.155], [0.045, 0.160], [0.105, 0.156], [0.165, 0.148],
    [0.245, 0.148], [0.330, 0.158], [0.410, 0.170], [0.480, 0.174],
    [0.525, 0.163], [0.552, 0.132], [0.560, 0.108],
  ].map(([y, r]) => new THREE.Vector2(r, y));   // 每项是 [高度, 半径]
  const torsoGeo = new THREE.LatheGeometry(profile, 24);
  const torso = new THREE.Mesh(torsoGeo, shirtMat);
  torso.scale.set(1.02, 1.0, 0.66);
  hips.add(torso);

  // 下摆 + 领口
  const hem = new THREE.Mesh(new THREE.TorusGeometry(0.152, 0.009, 6, 24), shirtMat);
  hem.rotation.x = Math.PI / 2;
  hem.scale.set(1.0, 0.66, 1.0);
  hem.position.y = 0.004;
  hips.add(hem);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.011, 6, 18), shirtMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.545;
  hips.add(collar);

  /* ---------------- 脖子 + 头 ---------------- */
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.052, 0.10, 14), skinMat);
  neck.position.y = 0.575;
  hips.add(neck);

  const head = new THREE.Group();
  head.position.y = 0.705;
  hips.add(head);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.104, 24, 18), skinMat);
  skull.scale.set(0.94, 1.06, 0.99);
  head.add(skull);

  // 下颌 + 下巴，让脸不是一颗球
  const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.078, 18, 14), skinMat);
  jaw.scale.set(0.92, 0.80, 0.96);
  jaw.position.set(0, -0.052, 0.012);
  head.add(jaw);
  const chin = new THREE.Mesh(new THREE.SphereGeometry(0.038, 12, 10), skinMat);
  chin.scale.set(1.0, 0.75, 0.9);
  chin.position.set(0, -0.075, 0.062);
  head.add(chin);

  // 鼻梁 + 鼻尖
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.019, 0.052, 8), skinMat);
  nose.rotation.x = Math.PI * 0.58;
  nose.position.set(0, -0.012, 0.098);
  head.add(nose);

  // 眉弓
  const brow = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.014, 0.022), skinMat);
  brow.position.set(0, 0.026, 0.088);
  head.add(brow);

  // 眼睛（小一点、往里塞，别做成两个球）
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8), eyeMat);
    eye.scale.set(1.25, 0.85, 0.6);
    eye.position.set(s * 0.036, 0.004, 0.089);
    head.add(eye);
    const eyebrow = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.008, 0.012), hairMat);
    eyebrow.position.set(s * 0.037, 0.031, 0.092);
    eyebrow.rotation.z = s * 0.08;
    head.add(eyebrow);
    // 耳朵
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), skinMat);
    ear.position.set(s * 0.098, -0.004, -0.004);
    ear.scale.set(0.45, 1.0, 0.72);
    head.add(ear);
  }

  // 头发：三个球叠出体积，再压一层刘海
  const hairA = new THREE.Mesh(new THREE.SphereGeometry(0.111, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.60), hairMat);
  hairA.scale.set(1.0, 1.08, 1.02);
  hairA.position.y = 0.006;
  hairA.rotation.x = -0.05;
  head.add(hairA);
  const hairB = new THREE.Mesh(new THREE.SphereGeometry(0.106, 18, 12), hairMat);
  hairB.scale.set(0.86, 0.72, 0.9);
  hairB.position.set(0, 0.028, -0.028);
  head.add(hairB);
  const fringe = new THREE.Mesh(new THREE.SphereGeometry(0.086, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), hairMat);
  fringe.scale.set(1.06, 0.62, 1.0);
  fringe.rotation.x = 0.55;
  fringe.position.set(0, 0.058, 0.052);
  head.add(fringe);
  // 鬓角
  for (const s of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.052, 0.03), hairMat);
    side.position.set(s * 0.088, 0.012, 0.036);
    side.rotation.z = s * 0.1;
    head.add(side);
  }

  /* ---------------- 手臂：上臂/前臂都带锥度 ---------------- */
  const arms = [], elbows = [];
  for (const s of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.196, 0.505, 0);
    shoulder.rotation.z = s * 0.06;
    hips.add(shoulder);
    arms.push(shoulder);

    // 三角肌：把肩膀和躯干的接缝盖住
    const deltoid = new THREE.Mesh(new THREE.SphereGeometry(0.064, 16, 12), shirtMat);
    deltoid.scale.set(1.0, 1.05, 0.9);
    deltoid.position.y = -0.012;
    shoulder.add(deltoid);

    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.053, 0.043, 0.28, 14), skinMat);
    upper.position.y = -0.15;
    shoulder.add(upper);

    // 短袖袖口（略微外翻）
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.062, 0.12, 16), shirtMat);
    sleeve.position.y = -0.075;
    shoulder.add(sleeve);
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.007, 6, 18), shirtMat);
    cuff.rotation.x = Math.PI / 2;
    cuff.position.y = -0.132;
    shoulder.add(cuff);

    const elbow = new THREE.Group();
    elbow.position.y = -0.295;
    shoulder.add(elbow);
    elbows.push(elbow);

    const elbowBall = new THREE.Mesh(new THREE.SphereGeometry(0.043, 12, 10), skinMat);
    elbow.add(elbowBall);
    const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.032, 0.255, 14), skinMat);
    fore.position.y = -0.13;
    elbow.add(fore);

    // 手：手掌 + 拇指
    const palm = new THREE.Mesh(new RoundedBoxGeometry(0.072, 0.098, 0.036, 1, 0.016), skinMat);
    palm.position.set(0, -0.30, 0.004);
    elbow.add(palm);
    // 拇指要长在手掌内侧（朝身体中线的方向），之前朝外反了
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.038, 3, 8), skinMat);
    thumb.rotation.z = -s * 0.9;
    thumb.position.set(-s * 0.038, -0.272, 0.012);
    elbow.add(thumb);
  }

  /* ---------------- 腿：大腿小腿都有锥度 ---------------- */
  const legs = [], knees = [], soles = [], feetParts = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.083, -0.015, 0);
    hips.add(hip);
    legs.push(hip);

    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.090, 0.068, 0.42, 16), denimMat);
    thigh.position.y = -0.225;
    hip.add(thigh);

    const knee = new THREE.Group();
    knee.position.y = -0.44;
    hip.add(knee);
    knees.push(knee);

    const kneeBall = new THREE.Mesh(new THREE.SphereGeometry(0.066, 14, 12), denimMat);
    kneeBall.scale.set(1.0, 0.9, 1.0);
    knee.add(kneeBall);

    const calf = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.040, 0.375, 16), denimMat);
    calf.position.y = -0.205;
    knee.add(calf);
    // 裤脚
    const cuff2 = new THREE.Mesh(new THREE.TorusGeometry(0.043, 0.008, 6, 16), denimMat);
    cuff2.rotation.x = Math.PI / 2;
    cuff2.position.y = -0.392;
    knee.add(cuff2);

    // 鞋：鞋帮 + 鞋底 + 鞋头
    const shoe = new THREE.Mesh(new RoundedBoxGeometry(0.098, 0.072, 0.23, 2, 0.03), shoeMat);
    shoe.position.set(0, -0.392, 0.035);
    knee.add(shoe);
    const sole = new THREE.Mesh(new RoundedBoxGeometry(0.104, 0.028, 0.245, 1, 0.012), soleMat);
    sole.position.set(0, -0.424, 0.04);
    knee.add(sole);
    soles.push(sole);
    const toe = new THREE.Mesh(new THREE.SphereGeometry(0.05, 14, 10), shoeMat);
    toe.scale.set(0.98, 0.66, 1.05);
    toe.position.set(0, -0.388, 0.145);
    knee.add(toe);
    // 鞋舌
    const tongue = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.03, 0.06, 1, 0.012), shoeMat);
    tongue.position.set(0, -0.356, 0.10);
    knee.add(tongue);
    feetParts.push([shoe, sole, toe, tongue]);
  }

  g.traverse(o => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });

  g.userData = { hips, torso, head, legs, knees, arms, elbows, soles, feetParts, HIP_Y };
  return g;
}

/* ------------------------------------------------------- 水花 */
// 游泳时水面上扩散的三圈涟漪
function makeWake(scene) {
  const g = new THREE.Group();
  g.visible = false;
  const rings = [];
  for (let i = 0; i < 3; i++) {
    const geo = new THREE.RingGeometry(0.40, 0.50, 28);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xdff2f8, transparent: true, opacity: 0.4,
      side: THREE.DoubleSide, depthWrite: false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.04;
    g.add(m);
    rings.push({ phase: i / 3, mesh: m });
  }
  g.userData = { rings };
  scene.add(g);
  return g;
}

/* ------------------------------------------------------- 玩家 */
export class Player {
  constructor(scene, grid) {
    this.grid = grid;
    this.mesh = makeCharacter();
    this.mesh.rotation.order = 'YXZ';   // 游泳要绕自身俯仰，先偏航再俯仰
    scene.add(this.mesh);
    this.pos = new THREE.Vector3(0, 0, 0);
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.onGround = true;
    this.walkPhase = 0;
    this.speed = 0;
    this.riding = false;
    this.bikeMesh = null;
    this.bikePivot = null;
    this.sitting = false;
    this.wheelie = 0;        // 0..1，翘头程度
    this.wheelieTarget = 0;
    this.swimming = false;
    this.creative = false;
    this.heights = null;      // 地面高度采样器（由 main 注入）
    this.groundY = 0;
    this.wake = makeWake(scene);
    this.landImpact = 0;     // 落地瞬间的竖直速度
    this.crashImpact = 0;    // 撞墙瞬间的法向速度
    this.bounds = 1400;
  }

  mountBike(mesh, opts = {}) {
    this.riding = true;
    this.bikeMesh = mesh;
    this.seatY = opts.seatY ?? 1.0;
    // 用后轮轴心当支点，翘头时前轮才会抬起来
    const ry = opts.rearY ?? 0.26;
    const rz = opts.rearZ ?? -0.52;
    const pivot = new THREE.Group();
    pivot.position.set(0, ry, rz);
    mesh.position.set(0, -ry, -rz);
    mesh.rotation.set(0, 0, 0);
    pivot.add(mesh);
    this.bikePivot = pivot;
    this.mesh.add(pivot);
  }

  dismountBike() {
    if (this.bikePivot) {
      if (this.bikeMesh) this.bikePivot.remove(this.bikeMesh);
      this.mesh.remove(this.bikePivot);
    }
    this.bikePivot = null;
    this.sitting = false;
    this.bikeMesh = null;
    this.riding = false;
    this.wheelie = 0;
    this.wheelieTarget = 0;
  }

  /** 换成骨骼人物：root 是 glTF 场景，avatar 是 Avatar 控制器 */
  useSkeletalAvatar(avatar) {
    // 换角色：先把旧的摘掉，别叠在一起
    if (this.avatar && this.avatar.root) {
      this.mesh.remove(this.avatar.root);
      if (this.avatar.mixer) this.avatar.mixer.stopAllAction();
    }
    // 不要动 position：载入时已经把它抬到"脚底贴地"的位置了
    avatar.root.rotation.set(0, 0, 0);
    this.mesh.add(avatar.root);
    // 程序化小人的部件直接摘掉，别留着占包围盒和阴影
    for (const c of [...this.mesh.children]) {
      if (c !== avatar.root) this.mesh.remove(c);
    }
    this.avatar = null;
    this.avatar = avatar;
    this.mesh.userData.hips = null;
  }

  get skeletal() { return !!this.avatar; }

  /** 切回最初那个程序化小人（骨骼角色会被摘掉） */
  useProcedural() {
    if (this.avatar) {
      if (this.avatar.root) this.mesh.remove(this.avatar.root);
      if (this.avatar.mixer) this.avatar.mixer.stopAllAction();
      this.avatar = null;
    }
    for (const c of [...this.mesh.children]) this.mesh.remove(c);
    const g = makeCharacter();
    for (const c of [...g.children]) this.mesh.add(c);
    this.mesh.userData = g.userData;
    this.wheelie = 0;
  }

  spawn(x, z) {
    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.mesh.position.copy(this.pos);   // 固定机位/暂停时也别把模型落在原点
  }

  update(dt, input, camYaw) {
    this.crashImpact = 0;
    // 输入方向（相对相机）
    let ix = 0, iz = 0;
    if (input.forward) iz -= 1;
    if (input.back) iz += 1;
    if (input.left) ix -= 1;
    if (input.right) ix += 1;
    const len = Math.hypot(ix, iz);
    let wishX = 0, wishZ = 0;
    if (len > 0) {
      ix /= len; iz /= len;
      const s = Math.sin(camYaw), c = Math.cos(camYaw);
      wishX = ix * c + iz * s;
      wishZ = -ix * s + iz * c;
    }
    const creative = this.creative;
    const target = creative
      ? (input.fast ? FLY_FAST : FLY)
      : (this.swimming ? 2.4 : (this.riding ? RIDE : (input.run ? RUN : WALK)));

    // 平滑加速
    const accel = creative ? 6.5 : (this.riding ? 4.2 : (this.onGround ? 14 : 5));
    this.vel.x += (wishX * target - this.vel.x) * Math.min(1, accel * dt);
    this.vel.z += (wishZ * target - this.vel.z) * Math.min(1, accel * dt);

    // 骑车按住空格翘头，松开落回
    this.wheelieTarget = (this.riding && input.jumpHeld) ? 1 : 0;
    this.wheelie += (this.wheelieTarget - this.wheelie) * Math.min(1, 9 * dt);

    if (creative) {
      // 创造模式：空格上升、Shift 下降，没有重力
      const up = input.jumpHeld ? 1 : 0;
      const down = input.descend ? 1 : 0;
      const vy = (up - down) * (input.fast ? FLY_FAST * 0.75 : FLY * 0.72);
      this.vel.y += (vy - this.vel.y) * Math.min(1, 11 * dt);
      this.onGround = false;
    } else {
      if (input.jump && this.onGround && !this.riding) {
        this.vel.y = JUMP;
        this.onGround = false;
        input.jump = false;
      }
      this.vel.y -= GRAVITY * dt;
    }

    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.pos.y += this.vel.y * dt;

    // 地面高度：人行道、台阶、广场各有各的高度，走上去会真的抬起来
    if (this.heights) {
      const gh = this.heights.sample(this.pos.x, this.pos.z);
      // 小台阶直接"迈"上去，高差过大就当墙（这里最高也就 1.4m，全都能迈）
      this.groundY = gh;
      // 上台阶：平滑地"迈"上去，不要瞬移
      if (this.onGround && gh > this.pos.y) {
        this.pos.y += (gh - this.pos.y) * Math.min(1, 14 * dt);
      }
    }

    const floor = this.heights ? this.groundY : 0;
    if (this.pos.y <= floor) {
      if (!this.onGround && !creative) this.landImpact = Math.max(0, -this.vel.y);
      this.pos.y = floor;
      if (this.vel.y < 0) this.vel.y = 0;
      this.onGround = !creative;
    }

    // 建筑碰撞：先粗筛再推出去
    // 撞墙的强度 = 碰撞前后的水平速度差（撞上墙速度会瞬间被吃掉），比逐面求法向可靠
    const speedBeforeHit = Math.hypot(this.vel.x, this.vel.z);
    for (let iter = 0; iter < 2; iter++) {
      let pushed = false;
      for (const c of this.grid.near(this.pos.x, this.pos.z)) {
        const colliderTop = c.baseY !== undefined ? c.baseY + c.h : c.h;
        if (this.pos.y > colliderTop - 0.2) continue;
        if (this.pos.x < c.minX - PLAYER_R - 1 || this.pos.x > c.maxX + PLAYER_R + 1) continue;
        if (this.pos.z < c.minZ - PLAYER_R - 1 || this.pos.z > c.maxZ + PLAYER_R + 1) continue;
        const inside = pointInPoly(this.pos.x, this.pos.z, c.p);
        let bestD = Infinity, nx = 0, nz = 0;
        for (let i = 0; i < c.p.length; i++) {
          const a = c.p[i], b = c.p[(i + 1) % c.p.length];
          const [qx, qz] = closestOnSeg(this.pos.x, this.pos.z, a[0], a[1], b[0], b[1]);
          const dx = this.pos.x - qx, dz = this.pos.z - qz;
          const d = Math.hypot(dx, dz);
          if (d < bestD) {
            bestD = d;
            if (d > 1e-4) { nx = dx / d; nz = dz / d; }
            else {
              const ex = b[0] - a[0], ez = b[1] - a[1];
              const l = Math.hypot(ex, ez) || 1;
              nx = -ez / l; nz = ex / l;
            }
          }
        }
        if (inside || bestD < PLAYER_R) {
          const push = inside ? PLAYER_R + bestD : PLAYER_R - bestD;
          this.pos.x += nx * push;
          this.pos.z += nz * push;
          // 沿墙滑动：去掉法线方向的速度
          const vn = this.vel.x * nx + this.vel.z * nz;
          if (vn < 0) {
            this.vel.x -= vn * nx;
            this.vel.z -= vn * nz;
          }
          pushed = true;
        }
      }
      if (!pushed) break;
    }
    this.crashImpact = Math.max(0, speedBeforeHit - Math.hypot(this.vel.x, this.vel.z));

    // 世界边界（进楼后会临时放开，室内单元在很远的地方）
    const B = this.bounds;
    this.pos.x = Math.max(-B, Math.min(B, this.pos.x));
    this.pos.z = Math.max(-B, Math.min(B, this.pos.z));

    // 朝向：移动时朝向速度方向
    const sp = Math.hypot(this.vel.x, this.vel.z);
    this.speed = sp;
    if (sp > 0.4) {
      const want = Math.atan2(this.vel.x, this.vel.z);
      let d = want - this.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.yaw += d * Math.min(1, 12 * dt);
    }

    this.mesh.position.copy(this.pos);
    this.mesh.rotation.y = this.yaw;
    this.animate(dt, sp);
  }

  animateSkeletal(dt, sp) {
    const k = Math.min(1, sp / RUN);
    let state = 'idle';
    if (this.swimming) state = 'swim';
    else if (this.riding) state = 'ride';
    else if (!this.onGround) state = 'jump';
    else state = k > 0.55 ? 'run' : (k > 0.08 ? 'walk' : 'idle');
    this._skelState = state;

    this.mesh.rotation.x = this.swimming ? -1.15 : 0;
    if (this.swimming) this.mesh.position.y = this.pos.y - 0.52;
    else if (this.riding) this.mesh.position.y = this.pos.y + (this.seatY ? 0 : 0);
    else this.mesh.position.y = this.pos.y;

    if (state === 'ride' && this.bikePivot) {
      this.bikePivot.rotation.x = -this.wheelie * 0.52;
    }
    this.avatar.update(state, dt, k);
  }

  // 程序化小人的动画关节会改变最低点；最后再做一次鞋底离地校正，避免穿进坡面/路沿。
  correctProceduralFeet() {
    if (this.riding || this.swimming || this.sitting || !this.onGround) return;
    const floor = this.groundY ?? this.pos.y;
    this.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.mesh);
    const lift = floor + 0.012 - box.min.y;
    // 只向上托，避免正在抬脚时把整个人往下吸进地面。
    if (lift > 0.001) this.mesh.position.y += Math.min(0.12, lift);
  }

  animateWake(dt) {
    const w = this.wake;
    if (!w) return;
    w.visible = this.swimming;
    if (!this.swimming) return;
    w.position.set(this.pos.x, this.pos.y, this.pos.z);
    for (const r of w.userData.rings) {
      r.phase = (r.phase + dt * 0.62) % 1;
      const k = r.phase;
      const sc = 0.7 + k * 1.9;
      r.mesh.scale.set(sc, sc, 1);
      r.mesh.material.opacity = 0.5 * (1 - k) * (1 - k);
    }
  }

  animate(dt, sp) {
    this.animateWake(dt);
    if (this.avatar) return this.animateSkeletal(dt, sp);
    const k = Math.min(1, sp / RUN);
    this.walkPhase += dt * (3.2 + sp * 1.25);
    const p = this.walkPhase;
    const amp = 0.14 + k * 0.72;
    const { hips, torso, head, legs, knees, arms, elbows, soles, feetParts, HIP_Y } = this.mesh.userData;

    if (this.creative) {
      const { hips, torso, head, legs, knees, arms, elbows } = this.mesh.userData;
      const sp2 = Math.min(1, Math.hypot(this.vel.x, this.vel.z) / FLY);
      const rising = this.vel.y > 1 ? 1 : 0;
      hips.position.y = 0.90;
      hips.rotation.x = -0.30 - sp2 * 0.35;               // 往前倾，像在飞
      legs[0].rotation.x = 0.55 + sp2 * 0.25;
      legs[1].rotation.x = 0.55 + sp2 * 0.25;
      knees[0].rotation.x = 0.28;
      knees[1].rotation.x = 0.34;
      arms[0].rotation.x = -0.25 - rising * 0.5;
      arms[1].rotation.x = -0.25 - rising * 0.5;
      arms[0].rotation.z = 0.35;
      arms[1].rotation.z = -0.35;
      elbows[0].rotation.x = 0.22;
      elbows[1].rotation.x = 0.22;
      torso.rotation.y = Math.sin(this.walkPhase * 0.6) * 0.05;
      head.rotation.x = 0.16;
      this.mesh.position.y = this.pos.y;
      this.mesh.rotation.x = 0;
      return;
    }
    if (this.swimming) {
      const { hips, torso, head, legs, knees, arms, elbows } = this.mesh.userData;
      const t = this.walkPhase * 1.4;
      this.mesh.rotation.x = -1.15;
      // 关键：把人按到水面以下，只露头和一点背，而不是浮在水面上
      this.mesh.position.y = this.pos.y - 0.52;
      hips.rotation.x = 0;
      hips.position.y = 0.90;
      arms[0].rotation.x = -2.5 + Math.sin(t) * 0.9;
      arms[1].rotation.x = -2.5 - Math.sin(t) * 0.9;
      elbows[0].rotation.x = 0.55;
      elbows[1].rotation.x = 0.55;
      legs[0].rotation.x = Math.sin(t * 2.1) * 0.42;
      legs[1].rotation.x = -Math.sin(t * 2.1) * 0.42;
      knees[0].rotation.x = 0.25;
      knees[1].rotation.x = 0.25;
      head.rotation.x = -0.55;               // 抬头换气
      torso.rotation.y = Math.sin(t) * 0.12;
      return;
    }
    this.mesh.rotation.x = 0;

    if (this.sitting) {
      const { hips, legs, knees, arms, elbows, torso } = this.mesh.userData;
      legs[0].rotation.x = -1.38;
      legs[1].rotation.x = -1.38;
      knees[0].rotation.x = 1.52;
      knees[1].rotation.x = 1.52;
      arms[0].rotation.x = -0.55;
      arms[1].rotation.x = -0.55;
      elbows[0].rotation.x = 0.75;
      elbows[1].rotation.x = 0.75;
      hips.position.y = 0.92;
      hips.rotation.x = 0.04;
      torso.rotation.y = 0;
      this.mesh.position.y = this.pos.y + 0.04;
      return;
    }

    if (this.riding) {
      const { hips, torso, head, legs, knees, arms, elbows } = this.mesh.userData;
      legs[0].rotation.x = -0.95;
      legs[1].rotation.x = -0.95;
      knees[0].rotation.x = 1.45;
      knees[1].rotation.x = 1.45;
      arms[0].rotation.x = -1.12;
      arms[1].rotation.x = -1.12;
      elbows[0].rotation.x = 0.3;
      elbows[1].rotation.x = 0.3;
      const w = this.wheelie;
      if (this.bikePivot) this.bikePivot.rotation.x = -w * 0.52;
      hips.position.y = (this.seatY || 1.0) + w * 0.05;
      hips.rotation.x = 0.06 + Math.min(0.08, sp * 0.01) - w * 0.30;
      hips.rotation.z = Math.sin(p * 0.5) * 0.012;
      torso.rotation.y *= 0.9;
      head.rotation.x = 0.02;
      this.mesh.position.y = this.pos.y;
      return;
    }

    const air = !this.onGround;
    const swing = Math.sin(p) * (air ? 0.35 : amp);

    if (air) {
      // 跳跃：收腿、抬手
      legs[0].rotation.x = -0.45;
      legs[1].rotation.x = 0.25;
      knees[0].rotation.x = 0.85;
      knees[1].rotation.x = 0.55;
      arms[0].rotation.x = -0.9;
      arms[1].rotation.x = -0.9;
      elbows[0].rotation.x = 0.5;
      elbows[1].rotation.x = 0.5;
    } else {
      legs[0].rotation.x = swing;
      legs[1].rotation.x = -swing;
      // 后摆的那条腿屈膝抬脚跟
      knees[0].rotation.x = Math.max(0, swing) * (0.45 + k * 0.75) + 0.04;
      knees[1].rotation.x = Math.max(0, -swing) * (0.45 + k * 0.75) + 0.04;
      arms[0].rotation.x = -swing * 0.72;
      arms[1].rotation.x = swing * 0.72;
      elbows[0].rotation.x = 0.12 + k * 0.55 + Math.max(0, swing) * 0.35;
      elbows[1].rotation.x = 0.12 + k * 0.55 + Math.max(0, -swing) * 0.35;
    }

    // 髋高：膝盖一弯腿就变短，得把骨盆压低，不然人会浮在半空走路
    const THIGH = 0.44, CALF = 0.438;   // 髋到膝、膝到鞋底，按建模时的实际尺寸
    const legLen = (h, kn) => THIGH * Math.cos(h) + CALF * Math.cos(h + kn);
    const dropL = legLen(legs[0].rotation.x, Math.abs(knees[0].rotation.x));
    const dropR = legLen(legs[1].rotation.x, Math.abs(knees[1].rotation.x));
    const support = Math.max(dropL, dropR);
    const bob = air ? 0 : Math.abs(Math.sin(p)) * 0.012 * k;
    hips.position.y = support + bob + 0.024;

    hips.rotation.x = -k * 0.07;
    hips.rotation.z = Math.sin(p) * 0.03 * k;

    // 上半身反向扭转 + 呼吸
    const breathe = Math.sin(performance.now() * 0.0016) * 0.006;
    torso.rotation.y = -Math.sin(p) * 0.12 * k;
    torso.scale.set(1.06, 1.0 + (sp < 0.4 ? breathe : 0), 0.64);
    head.rotation.y = Math.sin(p) * 0.06 * k;
    head.rotation.x = k * 0.03;

    // 脚踝补偿：鞋跟着小腿转会一直踮着脚，这里把它掰回来保持水平
    if (feetParts && feetParts.length === 2) {
      for (let i = 0; i < 2; i++) {
        const a = -(legs[i].rotation.x + knees[i].rotation.x) * 0.85;
        for (const part of feetParts[i]) part.rotation.x = a;
      }
    }

    this.mesh.position.y = this.pos.y;
    // 所有关节都摆完再贴地：算两只鞋底的世界高度，把骨盆整体压下去
    if (!air && soles && soles.length === 2) {
      this.mesh.updateMatrixWorld(true);
      const a = soles[0].getWorldPosition(_v1).y;
      const b = soles[1].getWorldPosition(_v2).y;
      hips.position.y -= (Math.min(a, b) - this.pos.y) - 0.026;
    }
    this.correctProceduralFeet();
  }
}

/* --------------------------------------------------- 第三人称相机 */
export class ThirdPersonCamera {
  constructor(camera, colliders) {
    this.camera = camera;
    this.colliders = colliders;
    this.yaw = Math.PI;
    this.pitch = 0.22;
    this.dist = 8;
    this.target = new THREE.Vector3();
    this.current = new THREE.Vector3();
    this.init = false;
  }

  orbit(dx, dy) {
    this.yaw -= dx * 0.0026;
    this.pitch = Math.max(-0.35, Math.min(1.15, this.pitch + dy * 0.0022));
  }

  zoom(delta) {
    this.dist = Math.max(2.2, Math.min(26, this.dist + delta * 0.01));
  }

  update(dt, player) {
    const ty = player.pos.y + 1.55;
    this.target.set(player.pos.x, ty, player.pos.z);

    const cp = Math.cos(this.pitch);
    const dirX = Math.sin(this.yaw) * cp;
    const dirY = Math.sin(this.pitch);
    const dirZ = Math.cos(this.yaw) * cp;
    let d = this.dist;

    // 简易遮挡：把相机拉近到墙面之前
    for (const c of this.colliders) {
      const top = (c.baseY || 0) + c.h;
      if (player.pos.y > top) continue;
      const hit = rayBox2D(this.target.x, this.target.z, dirX, dirZ, c, d);
      if (hit > 0.4) d = Math.min(d, hit);
    }
    d = Math.max(1.2, d - 0.35);

    const want = new THREE.Vector3(
      this.target.x + dirX * d,
      this.target.y + dirY * d,
      this.target.z + dirZ * d
    );
    // 最低不能钻到地面以下；注意地形起伏有几十米，不能用绝对 0.6
    const floorY = player.pos.y + 0.35;
    if (want.y < floorY) want.y = floorY;

    if (!this.init) { this.current.copy(want); this.init = true; }
    else this.current.lerp(want, Math.min(1, 12 * dt));

    this.camera.position.copy(this.current);
    this.camera.lookAt(this.target.x, this.target.y, this.target.z);
  }
}

// 2D 射线与 AABB 的进入距离（用于相机避让）
function rayBox2D(ox, oz, dx, dz, c, maxD) {
  let t0 = 0, t1 = maxD;
  for (const [o, d, mn, mx] of [[ox, dx, c.minX, c.maxX], [oz, dz, c.minZ, c.maxZ]]) {
    if (Math.abs(d) < 1e-6) {
      if (o < mn || o > mx) return -1;
    } else {
      let a = (mn - o) / d, b = (mx - o) / d;
      if (a > b) { const t = a; a = b; b = t; }
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) return -1;
    }
  }
  return t0;
}