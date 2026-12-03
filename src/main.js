import * as THREE from 'three';
import { buildWorld, pointInPoly, createBikeMesh } from './world.js';
import { Crowd } from './crowd.js';
import { createInterior } from './interior.js';
import { createGuard, poseGuard } from './guard.js';
import { Net } from './net.js';
import { Heights } from './heights.js';
import { loadTerrain, carveLakes } from './terrain.js';
import { SaveStore, localAdapter, emptyState } from './save.js';
import { buildLandmarks } from './landmarks.js';
import { Player, ThirdPersonCamera, CollisionGrid } from './player.js';
import { makeSky, buildMinimapCanvas, Minimap, LabelLayer } from './hud.js';
import { loadTextures, loadFacadePresets } from './textures.js';
import { VEHICLE_TYPES } from './vehicles.js';
import { loadRig } from './rig.js';
import { SkeletalAvatar, loadClipAvatar } from './avatar.js';
import { DEFAULT_LOOK, PALETTE, CHARACTERS, applyLook, cycle, describe } from './appearance.js';
import { buildRoute, Shuttle } from './shuttle.js';

const canvas = document.getElementById('game');
const params = new URLSearchParams(location.search);
const OVERVIEW = params.get('overview') === '1';
const CAM = params.get('cam') ? params.get('cam').split(',').map(Number) : null;
const FREE = OVERVIEW || !!CAM;
const AUTOSTART = params.get('shot') === '1' || FREE;

/* ------------------------------------------------------------ 渲染器 */
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xcfe0ee, 900, 7000);

const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.5, 9000);

const sky = makeSky();
scene.add(sky);
const skyU = sky.userData.uniforms;

const DAY_SUN = new THREE.Vector3(0.48, 0.80, 0.32).normalize();
const NIGHT_SUN = new THREE.Vector3(0.30, -0.28, 0.20).normalize();
skyU.sunDir.value.copy(DAY_SUN);

// 夜空星星
const stars = (() => {
  const N = 900;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random(), v = Math.random() * 0.85 + 0.02;
    const theta = u * Math.PI * 2, phi = Math.acos(v);
    const r = 5200;
    pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    pos[i * 3 + 1] = r * Math.cos(phi);
    pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const m = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.85 });
  const p = new THREE.Points(g, m);
  p.visible = false;
  p.frustumCulled = false;
  return p;
})();
scene.add(stars);

const hemi = new THREE.HemisphereLight(0xcfe2f5, 0x6d7051, 1.8);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xfff0d8, 3.8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 420;
const SH = 95;
sun.shadow.camera.left = -SH;
sun.shadow.camera.right = SH;
sun.shadow.camera.top = SH;
sun.shadow.camera.bottom = -SH;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.06;
sun.shadow.camera.updateProjectionMatrix();   // 改了 left/right 之后必须重建投影矩阵
scene.add(sun);
scene.add(sun.target);

/* ------------------------------------------------------------ 场景内容 */
let world, player, camCtl, minimap, bigmap, labels, grid, crowd;
let editorViewLock = null;   // 编辑器预览用的固定镜头，非空时跳过第三人称相机
let textures = null, interior = null, outdoor = null, terrainRef = null;
let look = { ...DEFAULT_LOOK };
let shuttles = [], aboardBus = null;

/* ------------------------------------------------------------ 摆渡车 */
function nearestStoppedShuttle(range = 5.5) {
  let best = null, bd = range * range;
  for (const b of shuttles) {
    if (b.dwell <= 0) continue;
    const dx = b.group.position.x - player.pos.x;
    const dz = b.group.position.z - player.pos.z;
    if (dx * dx + dz * dz < bd) { bd = dx * dx + dz * dz; best = b; }
  }
  return best;
}

function boardShuttle(bus) {
  aboardBus = bus;
  player.sitting = true;
  player.riding = false;
  camCtl.init = false;
}

function leaveShuttle() {
  if (!aboardBus) return;
  const side = aboardBus.group.rotation.y;
  player.pos.set(
    aboardBus.group.position.x + Math.cos(side) * 2.4,
    0,
    aboardBus.group.position.z - Math.sin(side) * 2.4
  );
  player.mesh.position.copy(player.pos);
  aboardBus = null;
  player.sitting = false;
  camCtl.init = false;
}

/* ------------------------------------------------------------ 创造模式 */
function toggleCreative() {
  const on = !player.creative;
  player.creative = on;
  document.body.classList.toggle('creative', on);
  const el = document.getElementById('flyTip');
  if (el) el.textContent = on
    ? '创造模式 · 空格上升 / Shift 下降 / Ctrl 加速 · 再按 F 退出'
    : '';
  if (on) {
    player.vel.y = 0;
    health = 100;
    updateHp();
    toast('创造模式：可以飞了');
  } else {
    toast('回到生存模式');
  }
}

/* ------------------------------------------------------------ 生死 */
// 校医院门朝北，复活点放在楼北侧 12m
const HOSPITAL = { x: 187.5, z: -480.3 };
const HOSPITAL_DOOR = { x: 187.5, z: -480.3 - 12 };

let _roadSegs = null;
function roadSegs() {
  if (_roadSegs) return _roadSegs;
  _roadSegs = [];
  for (const r of data.roads) {
    if (r.k === 'river') continue;
    for (let i = 1; i < r.p.length; i++) {
      _roadSegs.push([r.p[i - 1][0], r.p[i - 1][1], r.p[i][0], r.p[i][1]]);
    }
  }
  return _roadSegs;
}

// 桥上不淹人：湖面沿路挖过走廊，这里判定也要一致
function inCorridor(x, z, half) {
  for (const s of roadSegs()) {
    if (Math.abs(x - s[0]) > 300 && Math.abs(x - s[2]) > 300) continue;
    const dx = s[2] - s[0], dz = s[3] - s[1];
    const l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - s[0]) * dx + (z - s[1]) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = s[0] + t * dx, qz = s[1] + t * dz;
    if (Math.hypot(x - qx, z - qz) < half) return true;
  }
  return false;
}

// 人在水里应该浮在水面上，而不是沉到湖底
function waterLevelAt(x, z) {
  for (const a of world.waterAreas) {
    if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
    if (pointInPoly(x, z, a.p)) return a.level !== undefined ? a.level : 0.1;
  }
  return 0.1;
}

// y 传了就按高度判断：站在桥面上（比水位高）不算落水
function isInWater(x, z, y) {
  for (const a of world.waterAreas) {
    if (x < a.minX || x > a.maxX || z < a.minZ || z > a.maxZ) continue;
    if (pointInPoly(x, z, a.p)) {
      let inIsland = false;
      if (a.holes) {
        for (const h of a.holes) if (pointInPoly(x, z, h)) { inIsland = true; break; }
      }
      if (inIsland) continue;
      if (y !== undefined && a.level !== undefined && y > a.level + 0.25) continue;
      return true;
    }
  }
  for (const r of world.rivers) {
    const half = r.w / 2;
    for (let i = 1; i < r.p.length; i++) {
      const [x1, z1] = r.p[i - 1], [x2, z2] = r.p[i];
      const dx = x2 - x1, dz = z2 - z1;
      const l2 = dx * dx + dz * dz;
      let t = l2 ? ((x - x1) * dx + (z - z1) * dz) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = x1 + t * dx, qz = z1 + t * dz;
      if ((x - qx) * (x - qx) + (z - qz) * (z - qz) < half * half) return true;
    }
  }
  return false;
}

function hurt(amount) {
  health = Math.max(0, health - amount);
  lastHurt = performance.now();
  if (health <= 0) die('你溺水了');
}

function die(reason) {
  if (dead) return;
  dead = true;
  hideShout();
  forceDismount();
  const el = document.getElementById('death');
  el.querySelector('.reason').textContent = reason;
  document.body.classList.add('dead');
  setTimeout(respawn, 1900);
}

function respawn() {
  health = 100;
  lastHurt = 0;
  dead = false;
  document.body.classList.remove('dead');
  const spot = findSpawn(HOSPITAL_DOOR.x, HOSPITAL_DOOR.z);
  player.pos.set(spot.x, 0, spot.z);
  player.vel.set(0, 0, 0);
  player.mesh.position.copy(player.pos);
  camCtl.init = false;
  camCtl.yaw = Math.PI * 0.5;
  player.yaw = camCtl.yaw + Math.PI;
  promptEl.textContent = '';
  updateHp();
}

function forceDismount() {
  if (!player.riding) return;
  const idx = player.bikeIndex;
  player.dismountBike();
  if (idx != null && world.bikes) {
    hiddenBikes.delete(idx);
    placeBike(idx, world.bikes.spots[idx]);   // 车回到原来停的地方
  }
}

function findShore(x, z) {
  for (let r = 3; r < 90; r += 3) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (!isInWater(px, pz)) return { x: px, z: pz };
    }
  }
  return null;
}

/* ------------------------------------------------------- 保安骂人 */
const SCOLD = {
  spot: [                       // 发现你掉水里
    '喂！那儿不能下水！',
    '同学！站住！别动！',
    '谁让你下去的！',
    '湖边栏杆都拦不住你是吧？',
  ],
  grab: [                       // 伸手抓人
    '抓住我手！',
    '别乱蹬！',
    '过来！抓紧了！',
    '慢点儿，我拉你！',
  ],
  scold: [                      // 捞上来之后
    '不要命了？这水深两米多！',
    '学生证拿出来！哪个学院的？',
    '车里泡坏了你赔啊？',
    '说过多少遍了，湖边禁止下水！',
    '这要是晚上没人看见，你打算怎么办？',
    '下次再让我捞你一回试试！',
  ],
  leave: [                      // 走的时候
    '下次别让我看见你。',
    '回去把衣服换了，别感冒。',
    '记住今天这事儿。',
    '你自己想想吧。',
  ],
};

const said = new Set();
function pick(list) {
  const left = list.filter(x => !said.has(x));
  const pool = left.length ? left : list;
  const line = pool[Math.floor(Math.random() * pool.length)];
  said.add(line);
  if (said.size > 16) said.clear();
  return line;
}

let shoutTimer = 0;
function guardShout(text) {
  const el = document.getElementById('shout');
  if (!el) return;
  document.getElementById('shoutText').textContent = text;
  el.classList.add('show');
  clearTimeout(shoutTimer);
  shoutTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function hideShout() {
  const el = document.getElementById('shout');
  if (el) el.classList.remove('show');
  clearTimeout(shoutTimer);
}

// 找一个"往岸上走"的方向：采样一圈，挑完全不碰水的那条
function inlandDir(px, pz, fromX, fromZ) {
  let bx = px - fromX, bz = pz - fromZ;
  const l = Math.hypot(bx, bz) || 1;
  bx /= l; bz /= l;
  let best = { x: bx, z: bz }, bestWet = Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const dx = bx * Math.cos(a) - bz * Math.sin(a);
    const dz = bx * Math.sin(a) + bz * Math.cos(a);
    let wet = 0;
    for (let d = 3; d <= 34; d += 3) {
      if (isInWater(px + dx * d, pz + dz * d)) wet += 1 + (d < 10 ? 3 : 0);
    }
    if (wet < bestWet) { bestWet = wet; best = { x: dx, z: dz }; }
  }
  return best;
}

function startRescue() {
  const shore = findShore(player.pos.x, player.pos.z);
  if (!shore) return;              // 离岸太远，谁也救不了，只能淹死

  const wetX = player.pos.x, wetZ = player.pos.z;
  // 岸上落脚点：从岸边再往内陆退 2.2m
  let ix = shore.x - wetX, iz = shore.z - wetZ;
  const il = Math.hypot(ix, iz) || 1;
  ix /= il; iz /= il;
  const stand = { x: shore.x + ix * 5.5, z: shore.z + iz * 5.5 };   // 扛远一点再放下

  const dir = inlandDir(stand.x, stand.z, wetX, wetZ);
  const leavePos = { x: stand.x + dir.x * 34, z: stand.z + dir.z * 34 };

  // 一半几率骑电动车来，一半几率跑过来
  const byBike = Math.random() < 0.55;
  const startDist = byBike ? 46 : 16;
  const startPos = { x: stand.x + dir.x * startDist, z: stand.z + dir.z * startDist };

  const guard = createGuard();
  guard.position.set(startPos.x, 0, startPos.z);
  guard.lookAt(shore.x, 0, shore.z);
  scene.add(guard);

  let rig = null, bike = null;
  if (byBike) {
    bike = createBikeMesh('#2f3b4a');
    rig = new THREE.Group();
    rig.add(bike);
    rig.add(guard);
    guard.position.set(0, 0.52, 0);
    guard.rotation.set(0, 0, 0);
    rig.position.set(startPos.x, 0, startPos.z);
    rig.rotation.y = Math.atan2(shore.x - startPos.x, shore.z - startPos.z);
    scene.add(rig);
    poseGuard(guard, { baseY: 0.52 });
    // 坐姿：腿往前收
    const { legs } = guard.userData;
    legs[0].rotation.x = -1.05;
    legs[1].rotation.x = -1.05;
  } else {
    poseGuard(guard, { armRaise: 0 });
  }

  rescue = {
    t: 0,
    phase: byBike ? 'ride' : 'approach',
    byBike,
    guard,
    rig,
    bike,
    stand: new THREE.Vector3(stand.x, 0, stand.z),
    shore: new THREE.Vector3(shore.x, 0, shore.z),
    start: new THREE.Vector3(startPos.x, 0, startPos.z),
    leavePos: new THREE.Vector3(leavePos.x, 0, leavePos.z),
    water: new THREE.Vector3(wetX, 0, wetZ),
    rideEnd: null,
  };
  player.swimming = false;
  swimming = false;
  toast(byBike ? '保安骑车赶来了' : '保安冲过来了');
  setTimeout(() => { if (rescue) guardShout(pick(SCOLD.spot)); }, 900);
}

// 被拎着的时候是软塌塌的姿势
function limpPose(t) {
  const { hips, legs, knees, arms, elbows, head } = player.mesh.userData;
  const sw = Math.sin(t * 2.2) * 0.10;
  legs[0].rotation.x = 0.28 + sw;
  legs[1].rotation.x = 0.14 - sw;
  knees[0].rotation.x = 0.55;
  knees[1].rotation.x = 0.42;
  arms[0].rotation.x = 0.35 + sw * 0.6;
  arms[1].rotation.x = 0.42 - sw * 0.6;
  arms[0].rotation.z = -0.22;
  arms[1].rotation.z = 0.22;
  elbows[0].rotation.x = 0.35;
  elbows[1].rotation.x = 0.30;
  hips.rotation.x = 0.18;
  head.rotation.x = 0.22;
}

function updateRescue(dt) {
  const r = rescue;
  r.t += dt;                       // 阶段计时，各 case 只读不写
  const g = r.guard;
  const ease = k => k * k * (3 - 2 * k);

  switch (r.phase) {
    case 'ride': {
      // 骑着电动车从远处过来，停在离水边 7m 的地方
      const k = Math.min(1, r.t / 2.0);
      const e = ease(k);
      const stop = new THREE.Vector3().lerpVectors(r.start, r.shore, 0.82);
      r.rig.position.lerpVectors(r.start, stop, e);
      r.rig.rotation.y = Math.atan2(r.shore.x - r.rig.position.x, r.shore.z - r.rig.position.z);
      if (k >= 1) { r.rideEnd = r.rig.position.clone(); r.phase = 'dismount'; r.t = 0; }
      break;
    }
    case 'dismount': {
      // 下车，车留在原地
      const k = Math.min(1, r.t / 0.5);
      poseGuard(g, { baseY: 0.52 * (1 - k), crouch: k * 0.4 });
      if (k >= 1) {
        // 关键：下车后要把人从车这个父节点上摘下来，否则下面的世界坐标
        // 会变成"相对车的位置"，整个人被甩到几十米外，看着就像人没了
        r.rig.remove(g);
        scene.add(g);
        g.position.set(r.rideEnd.x, 0, r.rideEnd.z);
        g.rotation.set(0, 0, 0);
        poseGuard(g, {});
        r.phase = 'approach';
        r.t = 0;
        r.approachFrom = new THREE.Vector3(r.rideEnd.x, 0, r.rideEnd.z);
      }
      break;
    }
    case 'approach': {
      const from = r.approachFrom || r.start;
      const k = Math.min(1, r.t / (r.byBike ? 0.7 : 1.1));
      g.position.lerpVectors(from, r.shore, ease(k));
      poseGuard(g, { walk: r.t * 8.2 });
      g.lookAt(player.pos.x, 0, player.pos.z);
      if (k >= 1) { r.phase = 'reach'; r.t = 0; }
      break;
    }
    case 'reach': {
      const k = Math.min(1, r.t / 0.42);
      poseGuard(g, { armRaise: ease(k), crouch: ease(k) });
      g.lookAt(player.pos.x, 0, player.pos.z);
      if (k >= 1) { r.phase = 'lift'; r.t = 0; }
      break;
    }
    case 'lift': {
      const k = Math.min(1, r.t / 0.95);
      const e = ease(k);
      poseGuard(g, { armRaise: 1, crouch: 0.35 * (1 - e) });
      if (!r.saidGrab && e > 0.25) { r.saidGrab = true; guardShout(pick(SCOLD.grab)); }
      player.pos.x = r.water.x + (r.shore.x - r.water.x) * e;
      player.pos.z = r.water.z + (r.shore.z - r.water.z) * e;
      player.pos.y = -0.52 + e * 1.74;
      player.mesh.position.copy(player.pos);
      player.mesh.rotation.x = -1.15 * (1 - e);
      player.mesh.rotation.y = player.yaw;
      limpPose(r.t);
      if (k >= 1) { r.phase = 'carry'; r.t = 0; }
      break;
    }
    case 'carry': {
      const k = Math.min(1, r.t / 1.25);
      const e = ease(k);
      g.position.lerpVectors(r.shore, r.stand, e);
      poseGuard(g, { armRaise: 0.85, walk: r.t * 7.4 });
      g.lookAt(r.stand.x, 0, r.stand.z);
      const face = new THREE.Vector3().subVectors(r.stand, r.shore).normalize();
      player.pos.x = g.position.x + face.x * 0.72;
      player.pos.z = g.position.z + face.z * 0.72;
      player.pos.y = 1.22;
      player.mesh.position.copy(player.pos);
      player.mesh.rotation.x = 0;
      player.mesh.rotation.y = Math.atan2(face.x, face.z) + Math.PI;
      limpPose(r.t);
      if (k >= 1) { r.phase = 'setdown'; r.t = 0; }
      break;
    }
    case 'setdown': {
      const k = Math.min(1, r.t / 0.55);
      const e = ease(k);
      poseGuard(g, { armRaise: 0.85 * (1 - e), crouch: 0.4 * e });
      player.pos.y = 1.22 * (1 - e);
      player.mesh.position.copy(player.pos);
      player.mesh.rotation.x = 0;
      const { legs, knees, arms, elbows } = player.mesh.userData;
      legs[0].rotation.x = 0.28 * (1 - e);
      legs[1].rotation.x = 0.14 * (1 - e);
      knees[0].rotation.x = 0.55 * (1 - e);
      knees[1].rotation.x = 0.42 * (1 - e);
      arms[0].rotation.x = 0.35 * (1 - e);
      arms[1].rotation.x = 0.42 * (1 - e);
      arms[0].rotation.z = -0.22 * (1 - e);
      arms[1].rotation.z = 0.22 * (1 - e);
      elbows[0].rotation.x = 0.35 * (1 - e);
      elbows[1].rotation.x = 0.30 * (1 - e);
      if (!r.saidScold && k > 0.25) {
        r.saidScold = true;
        guardShout(pick(SCOLD.scold));   // 刚放下来就开骂
      }
      if (k >= 1) {
        r.phase = 'leave';
        r.t = 0;
      }
      break;
    }
    default: {
      // 先站在原地数落一顿，再往内陆走远，最后消失
      const HOLD = 1.5;
      const tt = Math.max(0, r.t - HOLD);
      const holdK = Math.min(1, r.t / HOLD);
      if (r.byBike && r.rideEnd) {
        if (!r.saidBye && r.t > 0.9) { r.saidBye = true; guardShout(pick(SCOLD.leave)); }
        const k = Math.min(1, tt / 1.3);
        g.position.lerpVectors(r.stand, r.rideEnd, ease(k));
        poseGuard(g, { walk: tt * 8 });
        if (tt < 0.05) g.lookAt(player.pos.x, 0, player.pos.z);
        else g.lookAt(r.rideEnd.x, 0, r.rideEnd.z);
        if (k >= 1) {
          r.phase = 'rideaway';
          r.t = 0;
          g.position.set(0, 0.52, 0);
          g.rotation.set(0, 0, 0);
          poseGuard(g, { baseY: 0.52 });
          r.rig.add(g);
        }
      } else {
        if (!r.saidBye && r.t > 0.9) { r.saidBye = true; guardShout(pick(SCOLD.leave)); }
        const k = Math.min(1, tt / 2.6);
        g.position.lerpVectors(r.stand, r.leavePos, ease(k));
        poseGuard(g, { walk: tt * 8 });
        if (tt < 0.05) g.lookAt(player.pos.x, 0, player.pos.z);
        else g.lookAt(r.leavePos.x, 0, r.leavePos.z);
        if (k >= 1) finishRescue();
      }
      break;
    }
    case 'rideaway': {
      const k = Math.min(1, r.t / 2.2);
      r.rig.position.lerpVectors(r.rideEnd, r.leavePos, ease(k));
      r.rig.rotation.y = Math.atan2(r.leavePos.x - r.rig.position.x, r.leavePos.z - r.rig.position.z);
      const { legs } = g.userData;
      legs[0].rotation.x = -1.05;
      legs[1].rotation.x = -1.05;
      if (k >= 1) finishRescue();
      break;
    }
  }
  updateHp();
}

function finishRescue() {
  const r = rescue;
  if (!r) return;
  scene.remove(r.guard);
  if (r.rig) scene.remove(r.rig);
  (r.rig || r.guard).traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  player.pos.y = 0;
  player.mesh.position.copy(player.pos);
  player.mesh.rotation.x = 0;
  player.swimming = false;
  waterTime = 0;
  lastHurt = 0;
  rescue = null;
  toast('被保安拎上岸了');
  setTimeout(hideShout, 1800);
}

function updateHp() {
  const fill = document.getElementById('hpFill');
  if (!fill) return;
  fill.style.width = Math.max(0, Math.min(100, health)) + '%';
  document.getElementById('hp').classList.toggle('low', health <= 35);
}

/* ------------------------------------------------------------ 存档 */
const store = new SaveStore(localAdapter);
let save = store.load() || emptyState();
if (save.look) look = { ...DEFAULT_LOOK, ...save.look };
const visited = new Set(save.visited || []);
let net = null;
let mpMode = params.get('mp') === '1';
let mpName = params.get('name') || '';
let health = 100;
let dead = false;
let swimming = false;
let waterTime = 0;
let rescue = null;
let lastHurt = 0;
let playtime = save.playtime || 0;
let distance = save.stats?.distance || 0;
let saveTimer = 0;
let toastTimer = 0;
let data = null;
let started = false;
let night = false;

const clock = new THREE.Clock();

async function boot() {
  const txt = document.getElementById('loadTxt');
  const t0 = performance.now();
  const res = await fetch('./data/campus.json?v=' + Date.now());   // 防止浏览器拿旧的校园数据
  if (!res.ok) throw new Error('数据加载失败 HTTP ' + res.status);
  data = await res.json();
  txt.textContent = '正在加载贴图…';
  let facadePresets = null;
  try { facadePresets = await loadFacadePresets(); } catch (e) { /* 用内置 */ }
  const tex = await loadTextures(renderer, facadePresets);
  textures = tex;

  txt.textContent = '正在加载地形…';
  let terrain = null;
  try {
    terrain = await loadTerrain();
    // 把湖挖出来：水面是平的，地形必须比水面低，不然只是一层贴在地上的水
    carveLakes(terrain, data.water, data.roads);
  } catch (e) { console.warn('地形加载失败，退回平地', e); }
  terrainRef = terrain;

  txt.textContent = '正在搭建 177 栋楼…';
  world = buildWorld(scene, data, tex, terrain);
  grid = new CollisionGrid(world.colliders);
  const heights = new Heights(data, terrain);
  heights.decks = world.decks || [];

  // 出生点：有存档就回到上次的位置；没有就放在中央食堂前的路口
  const fallback = findSpawn(95.3, -480.8);
  const spawn = save.pos ? findSpawn(save.pos.x, save.pos.z) : fallback;
  player = new Player(scene, grid);
  player.heights = heights;
  player.groundY = heights.sample(spawn.x, spawn.z);
  player.spawn(spawn.x, spawn.z);
  player.pos.y = player.groundY;

  camCtl = new ThirdPersonCamera(camera, world.colliders);
  camCtl.yaw = save.camYaw ?? 1.92;      // 站在主路上往西看，路一直铺到远处
  camCtl.pitch = save.camPitch ?? 0.22;
  camCtl.dist = save.camDist ?? 8;
  player.yaw = save.yaw ?? (camCtl.yaw + Math.PI);
  if (save.night) setNight(true);

  bindMapDrag();
  crowd = new Crowd(scene, data.roads, 70, heights);
  // 地标（南门、湖边亭子、看台、图书馆）：之前调用被删掉了，补回来，失败也不影响主场景
  try { buildLandmarks(scene, data, terrain); } catch (e) { console.warn('地标加载失败', e); }

  // 学生角色（CC0，Quaternius + 32 骨骼动画），支持在面板里切换
  const tag = document.getElementById('avatarTag');
  setCharacter(look.character ?? 0).catch(err => {
    console.warn('角色加载失败，回退真人模型', err);
    return loadRig('./assets/avatar/BaldMan_Painted_Rigged.fbx', {
      height: 1.76,
      texture: './assets/avatar/BaldMan_Default_AlbedoTransparency.png',
    }).then(rig => {
      player.useSkeletalAvatar(new SkeletalAvatar(rig));
      if (tag) tag.textContent = '真人模型';
    }).catch(e2 => {
      console.warn('真人模型也失败，回退程序化小人', e2);
      if (tag) tag.textContent = '简化模型';
    });
  });

  const mapCanvas = buildMinimapCanvas(data);
  minimap = new Minimap(document.getElementById('minimap'), mapCanvas, { range: 260, min: 60, max: 700, labels: data.labels });
  // 大地图默认把整个校区装进来（校区对角线约 1.9km），并且把所有点位名称都标出来
  bigmap = new Minimap(document.getElementById('bigmap'), mapCanvas, {
    range: 2000, min: 60, max: 2400, labels: data.labels, pannable: true, allLabels: true,
  });
  labels = new LabelLayer(scene, data.labels);

  updateStats();
  updateSaveInfo();
  document.getElementById('nb').textContent = world.stats.buildings;
  document.getElementById('nt').textContent = world.stats.trees;

  const ms = Math.round(performance.now() - t0);
  txt.textContent = `就绪 · ${world.stats.buildings} 栋建筑 · ${ms}ms`;

  document.getElementById('loading').classList.add('hide');
  const btn = document.getElementById('start');
  btn.disabled = false;
  document.getElementById('mpStart').disabled = false;
  const nickEl = document.getElementById('nick');
  nickEl.value = localStorage.getItem('guet.nick') || '';
  if (mpName) nickEl.value = mpName;

  if (params.get('noshadow') === '1') renderer.shadowMap.enabled = false;
  if (params.get('night') === '1') setNight(true);

  if (FREE) {
    document.body.classList.add('no-ui');
    document.getElementById('menu').classList.add('hide');
    started = true;
    scene.fog.far = 4000;
    if (CAM) {
      camera.position.set(CAM[0], CAM[1], CAM[2]);
      camera.lookAt(CAM[3], CAM[4], CAM[5]);
    }
  } else if (AUTOSTART) {
    document.getElementById('menu').classList.add('hide');
    started = true;
  }

  // 预览镜头：俯视编辑器当前视口中心，缩放越小（看得越远）相机越高
  function applyEditorView(v) {
    if (!v || !isFinite(v.x) || !isFinite(v.z)) return;
    const scale = Math.max(0.05, v.scale || 1);
    const extent = Math.max(40, Math.min(3000, 900 / scale));   // 大约能看到多少米
    editorViewLock = {
      x: v.x, y: extent * 1.05, z: v.z + extent * 0.55,
      tx: v.x, ty: 0, tz: v.z,
    };
    camera.position.set(editorViewLock.x, editorViewLock.y, editorViewLock.z);
    camera.lookAt(editorViewLock.tx, editorViewLock.ty, editorViewLock.tz);
  }
  window.__applyEditorView = applyEditorView;

  // 编辑器实时预览：换一份 campus.json 数据，把场景重建一遍（不刷新页面）
  window.__rebuildFromData = (newData) => {
    try {
      const t0 = performance.now();
      // 1) 拆掉旧的世界
      if (world && world.group) {
        scene.remove(world.group);
        world.group.traverse(o => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const ms = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of ms) { if (m.map) m.map.dispose(); m.dispose(); }
          }
        });
      }
      // 2) 换数据后重新搭
      data = newData;
      world = buildWorld(scene, data, textures, terrainRef);
      const heights = new Heights(data, terrainRef);
      heights.decks = world.decks || [];
      grid = new CollisionGrid(world.colliders);
      if (player) {
        player.grid = grid;
        player.heights = heights;
        player.groundY = heights.sample(player.pos.x, player.pos.z);
      }
      if (camCtl) camCtl.colliders = world.colliders;
      if (window.__game) {
        window.__game.world = world;
        window.__game.data = data;
      }
      const ms = Math.round(performance.now() - t0);
      console.log(`[editor] 场景已重建 ${ms}ms · 建筑 ${data.buildings.length} · 地面 ${data.ground.length}`);
      return { ok: true, ms, buildings: data.buildings.length };
    } catch (e) {
      console.error('[editor] 重建失败', e);
      return { ok: false, error: String(e && e.message || e) };
    }
  };

  // ---------------------------------------------------------- 数据热更新
  // 编辑器保存后，开着的游戏页面自动重建，不用手动刷新。
  // 编辑器里的 3D 预览是个 iframe，它自己走 postMessage，这里跳过。
  const inPreviewFrame = window.self !== window.top;
  if (!inPreviewFrame) {
    let knownVersion = null;
    const pollVersion = async () => {
      try {
        const j = await (await fetch('./api/version', { cache: 'no-store' })).json();
        if (!j.ok) return;
        if (knownVersion === null) { knownVersion = j.v; return; }
        if (j.v !== knownVersion) {
          knownVersion = j.v;
          toast('地图数据已更新，正在重建…');
          try {
            const fresh = await (await fetch('./data/campus.json?v=' + Date.now(), { cache: 'no-store' })).json();
            if (typeof window.__rebuildFromData === 'function') {
              // 原地重建：保留角色位置，不闪屏
              const res = window.__rebuildFromData(fresh);
              if (!res.ok) location.reload();
            } else {
              location.reload();
            }
          } catch (e) {
            location.reload();
          }
        }
      } catch (e) { /* 服务没起来就算了 */ }
    };
    setInterval(pollVersion, 2500);
    pollVersion();
  }

  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'guet:setData' && m.data) {
      const r = window.__rebuildFromData(m.data);
      // 让预览镜头跟着编辑器的视角走，否则改了半天看不见变哪儿了
      if (m.view) applyEditorView(m.view);
      if (ev.source) ev.source.postMessage({ type: 'guet:rebuilt', result: r }, '*');
    } else if (m.type === 'guet:ping') {
      if (ev.source) ev.source.postMessage({ type: 'guet:pong' }, '*');
    }
  });

  window.__game = { scene, camera, renderer, world, player, camCtl, data, setNight, minimap, bigmap, crowd, onUse, nearestBuilding, enterBuilding, leaveBuilding, saveNow, snapshot, store, isInWater, die, respawn, HOSPITAL, HOSPITAL_DOOR, startRescue, updateRescue, getRescue: () => rescue, isSwimming: () => swimming, getHealth: () => health, getLook: () => look, setCharacter, setLook: (l) => { look = { ...look, ...l }; if (window.__avatar) applyLook(window.__avatar.root, look); }, get shuttles() { return shuttles; }, get aboardBus() { return aboardBus; }, boardShuttle, leaveShuttle, getNet: () => net, startMultiplayer, toggleCreative };
}

function findSpawn(x, z) {
  if (isFree(x, z)) return { x, z };
  for (let r = 6; r < 160; r += 6) {
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const px = x + Math.cos(ang) * r;
      const pz = z + Math.sin(ang) * r;
      if (isFree(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

function isFree(x, z) {
  for (const c of world.colliders) {
    if (x > c.minX - 2 && x < c.maxX + 2 && z > c.minZ - 2 && z < c.maxZ + 2 && pointInPoly(x, z, c.p)) return false;
  }
  return true;
}

/* ------------------------------------------------------------ 昼夜 */
function setNight(on) {
  night = on;
  if (on) {
    skyU.sunDir.value.copy(NIGHT_SUN);
    skyU.topColor.value.set('#05080f');
    skyU.bottomColor.value.set('#16233a');
    skyU.sunPower.value = 0.15;
    stars.visible = true;
    hemi.color.set('#40557a');
    hemi.groundColor.set('#1b1f2a');
    hemi.intensity = 1.5;
    sun.color.set('#9fb8e0');
    sun.intensity = 1.8;
    scene.fog.color.set('#141d2c');
    world.wallMats.forEach(m => { m.emissiveIntensity = 1.0; });
    renderer.toneMappingExposure = 1.3;
  } else {
    skyU.sunDir.value.copy(DAY_SUN);
    stars.visible = false;
    hemi.color.set('#cfe2f5');
    hemi.groundColor.set('#6d7051');
    hemi.intensity = 1.8;
    sun.color.set('#fff0d8');
    sun.intensity = 3.8;
    scene.fog.color.set('#cfe0ee');
    world.wallMats.forEach(m => { m.emissiveIntensity = 0; });
    renderer.toneMappingExposure = 1.05;
  }
}

/* ------------------------------------------------------------ 输入 */
const keys = Object.create(null);
const input = { forward: false, back: false, left: false, right: false, run: false, jump: false, jumpHeld: false, descend: false };
let dragging = false;

function syncKeys() {
  input.forward = !!(keys['KeyW'] || keys['ArrowUp']);
  input.back = !!(keys['KeyS'] || keys['ArrowDown']);
  input.left = !!(keys['KeyA'] || keys['ArrowLeft']);
  input.right = !!(keys['KeyD'] || keys['ArrowRight']);
  input.run = !!(keys['ShiftLeft'] || keys['ShiftRight']);
  input.jumpHeld = !!keys['Space'];
  input.descend = !!(keys['ShiftLeft'] || keys['ShiftRight']);
  input.fast = !!(keys['ControlLeft'] || keys['ControlRight']);
}

window.addEventListener('keydown', e => {
  if (e.code === 'Tab') {
    e.preventDefault();
    if (started && labels) labels.toggle();
    return;
  }
  if (e.code === 'KeyN' && started) { setNight(!night); return; }
  if (e.code === 'KeyM' && started) { toggleBigMap(); return; }
  if (e.code === 'KeyB' && started && shuttles.length) {
    const on = !shuttles[0].forceActive;
    for (const b of shuttles) b.forceActive = on;
    toast(on ? '摆渡车：值班模式（5 辆随时发车）' : '摆渡车：按时刻表运营');
    return;
  }
  if (e.code === 'KeyE' && started) { onUse(); return; }
  if (e.code === 'KeyC' && started) { toggleLook(); return; }
  if (e.code === 'KeyR' && started && mapOpen()) { bigmap.recenter(); return; }
  if (e.code === 'KeyF' && started) { toggleCreative(); return; }
  if (e.code === 'Equal' || e.code === 'NumpadAdd') { if (mapOpen()) zoomMap(0.8); return; }
  if (e.code === 'Minus' || e.code === 'NumpadSubtract') { if (mapOpen()) zoomMap(1.25); return; }
  if (e.code === 'Space') {
    e.preventDefault();
    if (!e.repeat) input.jump = true;
  }
  keys[e.code] = true;
  syncKeys();
});
window.addEventListener('keyup', e => { keys[e.code] = false; syncKeys(); });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; syncKeys(); });

canvas.addEventListener('mousedown', e => {
  if (!started) return;
  if (mapOpen()) { toggleBigMap(false); return; }   // 大地图开着时点一下先关掉
  if (document.pointerLockElement !== canvas) {
    canvas.requestPointerLock?.();
  }
  dragging = true;
});
window.addEventListener('mouseup', () => { dragging = false; });

window.addEventListener('mousemove', e => {
  if (!started || !camCtl) return;
  const locked = document.pointerLockElement === canvas;
  if (!locked && !dragging) return;
  camCtl.orbit(e.movementX || 0, e.movementY || 0);
});

window.addEventListener('wheel', e => {
  if (!started) return;
  if (mapOpen()) {
    e.preventDefault();
    zoomMap(Math.exp(e.deltaY * 0.0013));
    return;
  }
  if (e.target && e.target.closest && e.target.closest('#mapWrap')) {
    e.preventDefault();
    minimap.zoom(Math.exp(e.deltaY * 0.0016));
    return;
  }
  camCtl?.zoom(e.deltaY);
}, { passive: false });

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (minimap) minimap.resize();
  if (bigmap && mapOpen()) bigmap.resize();
});

document.getElementById('start').addEventListener('click', () => {
  started = true;
  document.getElementById('menu').classList.add('hide');
  canvas.requestPointerLock?.();
});

/* ------------------------------------------------------------ 联机 */
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

async function startMultiplayer() {
  const nickEl = document.getElementById('nick');
  const name = (nickEl.value || '').trim().slice(0, 12) || ('同学' + Math.floor(Math.random() * 900 + 100));
  localStorage.setItem('guet.nick', name);
  const status = document.getElementById('mpStatus');
  const mpBtn = document.getElementById('mpStart');
  mpBtn.disabled = true;
  status.className = '';
  status.textContent = '连接服务器…';

  net = new Net(scene, { url: wsUrl(), name });
  net.onStatus = st => {
    if (st === 'closed') { status.className = 'err'; status.textContent = '连接断开'; }
    if (st === 'full') { status.className = 'err'; status.textContent = '服务器满了'; }
    if (st === 'error') { status.className = 'err'; status.textContent = '连不上服务器'; }
  };
  net.onCount = n => {
    const el = document.getElementById('npl');
    if (el) el.textContent = n;
    document.getElementById('onlineRow').style.display = '';
  };

  try {
    await net.connect();
  } catch (e) {
    status.className = 'err';
    status.textContent = '连不上服务器：' + e.message + '（要先运行 node server/index.mjs）';
    mpBtn.disabled = false;
    net = null;
    return;
  }
  status.className = 'ok';
  status.textContent = '已连接 · 你是第 ' + net.id + ' 号玩家';
  mpMode = true;
  document.body.classList.add('multiplayer');
  document.getElementById('menu').classList.add('hide');
  started = true;
  canvas.requestPointerLock?.();
}

document.getElementById('mpStart').addEventListener('click', startMultiplayer);

/* ------------------------------------------------------------ 进出楼 */
const NOT_ENTERABLE = new Set(['shed', 'garage', 'roof', 'construction', 'stadium', 'sports_hall']);
const canEnter = (c) => !!c.n && c.h >= 5 && !NOT_ENTERABLE.has(c.k);

// 只有站在门口附近才能进，不是贴着墙就行
function nearestBuilding(range = 3.4) {
  let best = null, bestD = range * range;
  for (const c of world.colliders) {
    if (!canEnter(c) || !c.door) continue;
    const dx = c.door[0] - player.pos.x;
    const dz = c.door[1] - player.pos.z;
    const d = dx * dx + dz * dz;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

function onUse() {
  if (aboardBus) { leaveShuttle(); return; }
  if (interior) { leaveBuilding(); return; }
  const bus = nearestStoppedShuttle();
  if (bus && !player.riding) { boardShuttle(bus); return; }
  if (player.riding) { toggleBike(); return; }

  // 车和楼都在旁边时，按距离近的来
  const bi = nearestBike();
  const b = nearestBuilding();
  let bikeD = Infinity, bldD = Infinity;
  if (bi >= 0) {
    const sp = world.bikes.spots[bi];
    bikeD = Math.hypot(sp.x - player.pos.x, sp.z - player.pos.z);
  }
  if (b) bldD = Math.hypot(b.door[0] - player.pos.x, b.door[1] - player.pos.z);
  if (bi >= 0 && bikeD <= bldD) { toggleBike(); return; }
  if (b) enterBuilding(b);
}

function enterBuilding(c) {
  const fake = { p: c.p, n: c.n, k: c.k };
  interior = createInterior(fake, textures);
  scene.add(interior.group);
  outdoor = { x: player.pos.x, z: player.pos.z, yaw: player.yaw, camYaw: camCtl.yaw };

  player.grid = new CollisionGrid(interior.colliders);
  player.bounds = 1e6;
  player.pos.set(interior.spawn.x, 0, interior.spawn.z);
  player.mesh.position.copy(player.pos);
  player.yaw = Math.PI;
  camCtl.colliders = interior.colliders;
  camCtl.yaw = 0;
  camCtl.init = false;
  outdoor.dist = camCtl.dist;
  camCtl.dist = 3.6;
  if (player.riding) toggleBike();

  if (c.n && !visited.has(c.n)) {
    visited.add(c.n);
    updateStats();
  }
  document.body.classList.add('indoor');
  document.getElementById('indoorName').textContent = interior.name;
  promptEl.textContent = '';
  document.exitPointerLock?.();
}

function leaveBuilding() {
  if (!interior) return;
  scene.remove(interior.group);
  interior.group.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
  interior = null;
  document.body.classList.remove('indoor');
  player.grid = grid;
  player.bounds = 1400;
  player.pos.set(outdoor.x, 0, outdoor.z);
  player.mesh.position.copy(player.pos);
  player.yaw = outdoor.yaw;
  camCtl.colliders = world.colliders;
  camCtl.yaw = outdoor.camYaw;
  camCtl.dist = outdoor.dist || 8;
  camCtl.init = false;
  promptEl.textContent = '';
}

/* ------------------------------------------------------- 共享电动车 */
function groundAt(x, z) {
  // 用 heights 而不是 terrain：车停在人行道上，要算上人行道那 0.22m
  return player.heights ? player.heights.sample(x, z) : 0;
}

const hiddenBikes = new Set();
const _bm = new THREE.Matrix4();
const _bq = new THREE.Quaternion();
const _bp = new THREE.Vector3();
const _bs = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

function bikeMeshOf(spot) {
  return world.bikes.meshes[spot.type | 0] || world.bikes.meshes[0];
}

function bikeLocalIndex(i) {
  const spots = world.bikes.spots;
  const t = spots[i].type | 0;
  let n = 0;
  for (let k = 0; k < i; k++) if ((spots[k].type | 0) === t) n++;
  return n;
}

function placeBike(i, spot) {
  const mesh = bikeMeshOf(spot);
  _bp.set(spot.x, 0, spot.z);
  _bq.setFromAxisAngle(_up, spot.rot);
  _bm.compose(_bp, _bq, _bs);
  mesh.setMatrixAt(bikeLocalIndex(i), _bm);
  mesh.instanceMatrix.needsUpdate = true;
}

function hideBike(i) {
  const spot = world.bikes.spots[i];
  const mesh = bikeMeshOf(spot);
  _bm.makeScale(0.0001, 0.0001, 0.0001);
  mesh.setMatrixAt(bikeLocalIndex(i), _bm);
  mesh.instanceMatrix.needsUpdate = true;
}

function nearestBike(range = 3.6) {
  if (!world?.bikes) return -1;
  let best = -1, bestD = range * range;
  const spots = world.bikes.spots;
  for (let i = 0; i < spots.length; i++) {
    if (hiddenBikes.has(i)) continue;
    const dx = spots[i].x - player.pos.x, dz = spots[i].z - player.pos.z;
    const d = dx * dx + dz * dz;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function toggleBike() {
  if (!world?.bikes) return;
  if (player.riding) {
    const idx = player.bikeIndex;
    const spot = world.bikes.spots[idx];
    spot.x = player.pos.x;
    spot.z = player.pos.z;
    spot.rot = player.yaw;
    player.dismountBike();
    hiddenBikes.delete(idx);
    placeBike(idx, spot);
    // 下车往左让一点，别站在车里
    player.pos.x += Math.cos(player.yaw) * 0.9;
    player.pos.z -= Math.sin(player.yaw) * 0.9;
    player.mesh.position.copy(player.pos);
    promptEl.textContent = '';
    return;
  }
  const idx = nearestBike();
  if (idx < 0) return;
  const spot = world.bikes.spots[idx];
  const mesh = createBikeMesh(spot.type | 0);
  player.bikeIndex = idx;
  player.mountBike(mesh, VEHICLE_TYPES[spot.type | 0]);
  hiddenBikes.add(idx);
  hideBike(idx);
  promptEl.textContent = '';
}

/* ------------------------------------------------------------ 存档 */
function snapshot() {
  const pos = (interior && outdoor)
    ? { x: outdoor.x, y: 0, z: outdoor.z }
    : { x: player.pos.x, y: 0, z: player.pos.z };
  return {
    ...save,
    mode: 'solo',
    pos,
    yaw: player.yaw,
    camYaw: camCtl.yaw,
    camPitch: camCtl.pitch,
    camDist: camCtl.dist,
    night,
    playtime: Math.round(playtime),
    visited: [...visited],
    stats: { distance: Math.round(distance) },
    look,
  };
}

function saveNow(showToast = false) {
  save = snapshot();
  const ok = store.save(save);
  if (ok && showToast) toast('已保存');
  return ok;
}

function toast(text) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

function updateStats() {
  document.getElementById('nv').textContent = visited.size;
  document.getElementById('nd').textContent = (distance / 1000).toFixed(1);
}

function updateSaveInfo() {
  const el = document.getElementById('saveInfo');
  if (!el) return;
  if (!save.t) {
    el.textContent = '进度会自动保存在这台电脑上';
    return;
  }
  const mins = Math.max(0, Math.round((Date.now() - save.t) / 60000));
  const when = mins < 1 ? '刚刚' : mins < 60 ? mins + ' 分钟前' : Math.round(mins / 60) + ' 小时前';
  el.textContent = `上次存档：${when} · 进过 ${visited.size} 栋楼`;
}

/* ------------------------------------------------------------ 大地图拖动 */
function bindMapDrag() {
  const el = document.getElementById('bigmap');
  let drag = null;
  el.addEventListener('pointerdown', e => {
    if (!mapOpen()) return;
    drag = { px: e.clientX, py: e.clientY, x: bigmap.pan.x, z: bigmap.pan.z };
    try { el.setPointerCapture(e.pointerId); } catch (_) { /* 合成的 pointer 事件没有捕获目标 */ }
    el.classList.add('dragging');
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('pointermove', e => {
    if (!drag) return;
    // 像素位移 -> 米（拖多少走多少，内容跟着手指走）
    const perPx = bigmap.range / bigmap.w;
    bigmap.pan.x = drag.x - (e.clientX - drag.px) * perPx;
    bigmap.pan.z = drag.z - (e.clientY - drag.py) * perPx;
    e.preventDefault();
  });
  const end = e => {
    if (!drag) return;
    drag = null;
    el.classList.remove('dragging');
    try { el.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', e => { bigmap.recenter(); e.stopPropagation(); });
}

/* ------------------------------------------------------------ 外观 */
const charCache = new Map();

/** 切换角色：载入（有缓存就直接用）→ 挂到玩家身上 → 套用外观 */
async function setCharacter(index) {
  const id = ((index ?? 0) + CHARACTERS.length) % CHARACTERS.length;
  look.character = id;
  const def = CHARACTERS[id];
  const tag = document.getElementById('avatarTag');

  // 最初那个程序化小人
  if (def.procedural) {
    player.useProcedural();
    window.__avatar = null;
    if (tag) tag.textContent = def.name;
    refreshLookPanel();
    return null;
  }

  let av = charCache.get(def.id);
  if (!av) {
    av = def.rig
      ? new SkeletalAvatar(await loadRig('./assets/avatar/BaldMan_Painted_Rigged.fbx', {
          height: 1.76,
          texture: './assets/avatar/BaldMan_Default_AlbedoTransparency.png',
        }))
      : await loadClipAvatar('./assets/avatar/q/' + def.file, { height: 1.76 });
    charCache.set(def.id, av);
  } else {
    av.root.visible = true;
  }
  player.useSkeletalAvatar(av);
  if (!def.rig) applyLook(av.root, look);
  window.__avatar = av;
  if (tag) tag.textContent = def.name;
  refreshLookPanel();
  return av;
}

let lookOpen = false;

function toggleLook(force) {
  lookOpen = force !== undefined ? force : !lookOpen;
  document.body.classList.toggle('look-open', lookOpen);
  if (lookOpen) {
    document.exitPointerLock?.();
    refreshLookPanel();
  } else {
    saveNow(false);           // 关面板时存一次
  }
}

function refreshLookPanel() {
  const panel = document.getElementById('lookPanel');
  if (!panel) return;
  panel.querySelectorAll('.row').forEach(row => {
    const key = row.dataset.key;
    const b = row.querySelector('b');
    if (b) b.textContent = describe(look, key);
  });
}

function changeLook(key, dir) {
  if (key === 'character') {
    const next = ((look.character ?? 0) + dir + CHARACTERS.length) % CHARACTERS.length;
    setCharacter(next).then(() => saveNow(false)).catch(e => console.warn(e));
    return;
  }
  look = cycle(look, key, dir);
  if (window.__avatar) applyLook(window.__avatar.root, look);
  refreshLookPanel();
}

document.getElementById('lookPanel')?.addEventListener('click', e => {
  const row = e.target.closest('.row');
  if (!row) return;
  // 点左边 = 上一项，点右边 = 下一项
  const rect = row.getBoundingClientRect();
  const dir = (e.clientX - rect.left) < rect.width * 0.45 ? -1 : 1;
  changeLook(row.dataset.key, dir);
});

/* ------------------------------------------------------------ 大地图 */
const mapInfoEl = document.getElementById('mapInfo');
function mapOpen() { return document.body.classList.contains('map-open'); }
let _lastLabelN = -1, _lastLabelR = -1;

function updateMapInfo() {
  if (!bigmap) return;
  const n = bigmap._labelCount || 0;
  mapInfoEl.textContent = `视野 ${Math.round(bigmap.range)} m · 图上 ${n} 个点位`;
}

function zoomMap(factor) {
  if (!bigmap) return;
  bigmap.zoom(factor);
  updateMapInfo();
}

function toggleBigMap(force) {
  if (!bigmap) return;
  const open = force !== undefined ? force : !mapOpen();
  document.body.classList.toggle('map-open', open);
  if (open) {
    document.exitPointerLock?.();
    bigmap.resize();
    updateMapInfo();
  }
}

/* ------------------------------------------------------------ 主循环 */
let fpsAcc = 0, fpsFrames = 0, fpsTimer = 0;
const _coord = document.getElementById('coord');
const _fps = document.getElementById('fps');
const _near = document.getElementById('near').querySelector('b');
const promptEl = document.getElementById('prompt');

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, clock.getDelta());

  if (world && player && camCtl) {
    if (OVERVIEW) {
      const t = performance.now() * 0.00006;
      camera.position.set(Math.cos(t) * 900, 460, Math.sin(t) * 900);
      camera.lookAt(0, 0, 0);
    } else if (CAM) {
      // 固定机位，给截图/调试用
    } else {
      if (started && !dead && rescue) {
        updateRescue(dt);
      } else if (started && !dead) {
        const px = player.pos.x, pz = player.pos.z;
        if (!aboardBus) player.update(dt, input, camCtl.yaw);
        else player.animate(dt, 0);

        // 骑车撞墙：撞得越狠掉得越多，撞太狠会摔下来
        if (!player.creative && player.riding && player.crashImpact > 5) {
          hurt((player.crashImpact - 5) * 3.2);
          if (player.crashImpact > 8.5) {
            forceDismount();
            toast('撞得太狠，摔下车了');
          }
        }
        // 坠落伤害
        if (!player.creative && player.landImpact > 13) {
          hurt((player.landImpact - 13) * 4.2);
          player.landImpact = 0;
        }

        // 落水：先从车上摔下来，再慢慢掉血；保安会来捞
        const inWater = !player.creative && player.pos.y < 0.6 && isInWater(player.pos.x, player.pos.z, player.pos.y);
        if (inWater) {
          if (player.riding) {
            forceDismount();
            toast('车沉了');
          }
          swimming = true;
          waterTime += dt;
          hurt(8 * dt);
          if (waterTime > 2.2 && !rescue) startRescue();
        } else {
          swimming = false;
          waterTime = 0;
        }
        player.swimming = swimming;
        if (swimming && !player.creative) {
          // 浮在水面
          const lvl = waterLevelAt(player.pos.x, player.pos.z);
          player.pos.y += (lvl - player.pos.y) * Math.min(1, 10 * dt);
          player.vel.y = 0;
        }
        if (!swimming && health < 100 && performance.now() - lastHurt > 5000) {
          health = Math.min(100, health + 7 * dt);
        }
        updateHp();
        if (!interior) {
          const moved = Math.hypot(player.pos.x - px, player.pos.z - pz);
          if (moved < 20) distance += moved;   // 排除传送
        }
        playtime += dt;
        saveTimer += dt;
        if (saveTimer > 8) { saveTimer = 0; saveNow(false); updateSaveInfo(); }
      } else {
        // 菜单背景里让相机慢慢转
        camCtl.yaw += dt * 0.06;
        player.animate(dt, 0);
      }
      crowd?.update(dt);
      if (net) {
        net.sendState(player.pos, player.yaw, player.riding, player.swimming, player.wheelie > 0.2);
        net.update();
      }
      // 跟车间距控制：离前车太近就减速
      if (shuttles.length > 1) {
        const total = shuttles[0].route.total;
        const minGap = total / (shuttles.length * 2.2);
        for (const b of shuttles) {
          let gap = Infinity;
          for (const o of shuttles) {
            if (o === b) continue;
            // 只关心"我前方"的车：后车减速，前车照常跑，否则会互相等成一对
            const d = (o.s - b.s) * b.dir;
            if (d > 0 && d < gap) gap = d;
          }
          b.speedScale = gap < minGap ? 0.2 : (gap < minGap * 1.5 ? 0.55 : 1);
        }
      }
      for (const b of shuttles) b.update(dt, new Date());
      if (aboardBus) {
        // 坐在车上：人跟着车走，镜头跟着人
        const seat = new THREE.Vector3(0.38, 0.5, 1.15).applyMatrix4(aboardBus.group.matrixWorld);
        player.pos.set(seat.x, 0, seat.z);
        player.mesh.position.set(seat.x, seat.y, seat.z);
        player.mesh.rotation.y = aboardBus.group.rotation.y;
      }
      if (editorViewLock) {
        // 预览模式：镜头固定在编辑器视口，不跟角色走
        camera.position.set(editorViewLock.x, editorViewLock.y, editorViewLock.z);
        camera.lookAt(editorViewLock.tx, editorViewLock.ty, editorViewLock.tz);
      } else {
        camCtl.update(dt, player);
      }
      labels?.update(player);

      // 交互提示：上车 > 出楼 > 下车 > 上摆渡车 > 骑车 > 进楼
      if (started) {
        let text = '';
        if (aboardBus) {
          text = `按 E 下车 · ${aboardBus.message}`;
        } else if (interior) {
          text = '按 E 走出这栋楼';
        } else if (player.riding) {
          text = '按 E 下车';
        } else {
          const bus = nearestStoppedShuttle();
          if (bus) text = `按 E 上摆渡车 · ${bus.message}`;
          else if (nearestBike() >= 0) text = '按 E 骑走这辆共享电动车';
          else {
            const b = nearestBuilding(9);
            if (b) text = `按 E 进入 ${b.n}`;
          }
        }
        promptEl.textContent = text;
      }
      if (interior) minimap?.drawIndoor(interior.name);
      else minimap?.draw(player, camCtl.yaw);
      if (mapOpen()) {
        bigmap?.draw(player, camCtl.yaw);
        // 点位数量变了才更新标题，避免每帧写 DOM
        if (bigmap) {
          const n = bigmap._labelCount;
          const r = Math.round(bigmap.range);
          if (n !== _lastLabelN || r !== _lastLabelR) {
            _lastLabelN = n; _lastLabelR = r;
            updateMapInfo();
          }
        }
      }
    }
    // 太阳跟着观察点走，保证阴影贴图总覆盖眼前这块
    const fx = (started && !FREE) ? player.pos.x : camera.position.x;
    const fz = (started && !FREE) ? player.pos.z : camera.position.z;
    sun.position.set(fx + 90, 150, fz + 60);
    sun.target.position.set(fx, 0, fz);
    sun.target.updateMatrixWorld();
    sky.position.copy(camera.position);
    stars.position.copy(camera.position);
  }

  renderer.render(scene, camera);

  // HUD
  fpsFrames++;
  fpsTimer += dt;
  if (fpsTimer > 0.5) {
    _fps.textContent = Math.round(fpsFrames / fpsTimer);
    fpsFrames = 0; fpsTimer = 0;
    if (player && data) {
      const lat = data.meta.lat0 - player.pos.z / data.meta.m_per_deg_lat;
      const lon = data.meta.lon0 + player.pos.x / data.meta.m_per_deg_lon;
      _coord.textContent = lat.toFixed(5) + ', ' + lon.toFixed(5);
    }
  }
  // 附近建筑
  if (labels && player && !OVERVIEW) {
    let best = null, bestD = 70 * 70;
    for (const it of labels.items) {
      if (it.d2 < bestD) { bestD = it.d2; best = it.l; }
    }
    _near.textContent = best ? best.n : '空地';
  }
}

window.addEventListener('pagehide', () => { if (started) saveNow(false); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && started) saveNow(false);
});

document.getElementById('resetSave')?.addEventListener('click', () => {
  if (!confirm('清掉这台电脑上的进度，从头开始？')) return;
  store.clear();
  location.reload();
});

boot().then(() => animate()).catch(err => {
  console.error(err);
  document.getElementById('loadTxt').textContent = '加载失败：' + err.message;
  document.querySelector('.spinner').style.display = 'none';
});