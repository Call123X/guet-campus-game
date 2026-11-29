// 真人模型：CC0 的 Mixamo 骨架人物（BaldMan_Painted_Rigged, OpenGameArt）
// 模型没有动画片段，所以这里直接驱动骨骼做程序化动画——
// 蒙皮网格会跟着骨骼平滑变形，比之前那种"方块拼的小人"真实得多。
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

// Mixamo 骨骼名 → 语义
const BONE_MAP = {
  hips: /Hips$/i,
  spine: /Spine$/i,
  spine1: /Spine1$/i,
  spine2: /Spine2$/i,
  neck: /Neck$/i,
  head: /Head$/i,
  lShoulder: /LeftShoulder$/i,
  lArm: /LeftArm$/i,
  lForeArm: /LeftForeArm$/i,
  lHand: /LeftHand$/i,
  rShoulder: /RightShoulder$/i,
  rArm: /RightArm$/i,
  rForeArm: /RightForeArm$/i,
  rHand: /RightHand$/i,
  lUpLeg: /LeftUpLeg$/i,
  lLeg: /LeftLeg$/i,
  lFoot: /LeftFoot$/i,
  rUpLeg: /RightUpLeg$/i,
  rLeg: /RightLeg$/i,
  rFoot: /RightFoot$/i,
};

const REST = new Map();   // 记录初始旋转，动画时以它为基准

function findBones(root) {
  const out = {};
  const all = [];
  root.traverse(o => { if (o.isBone) all.push(o); });
  for (const [key, re] of Object.entries(BONE_MAP)) {
    out[key] = all.find(b => re.test(b.name)) || null;
  }
  return out;
}

export async function loadRig(url, { height = 1.76, texture } = {}) {
  const loader = new FBXLoader();
  const obj = await new Promise((res, rej) => loader.load(url, res, undefined, rej));

  // 缩到 1.76m，脚底贴地
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  const k = height / (size.y || height);
  obj.scale.setScalar(k);
  const box2 = new THREE.Box3().setFromObject(obj);
  obj.position.y -= box2.min.y;

  const tex = texture ? await new THREE.TextureLoader().loadAsync(texture) : null;
  if (tex) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
  }
  obj.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (tex) m.map = tex;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.transparent = false;
      m.alphaTest = 0.5;
      m.roughness = 0.72;
      m.metalness = 0.0;
      m.skinning = true;
      m.needsUpdate = true;
    }
  });

  const bones = findBones(obj);
  for (const b of Object.values(bones)) {
    if (b) REST.set(b, b.rotation.clone());
  }
  return { root: obj, bones, scale: k };
}

/**
 * 程序化骨骼动画。
 * 约定：Mixamo 骨架里，绕 X 轴负值是"往前抬"，正座标是"往后摆"。
 */
export class RigAnimator {
  constructor(bones) {
    this.b = bones;
    this.phase = 0;
    this.t = 0;
    this.lean = 0;
    this._tmp = new THREE.Euler();
  }

  reset() {
    for (const [bone, rot] of REST) bone.rotation.copy(rot);
  }

  // 在初始旋转上叠加
  set(bone, x, y = 0, z = 0) {
    if (!bone) return;
    const base = REST.get(bone);
    if (base) bone.rotation.set(base.x + x, base.y + y, base.z + z);
    else bone.rotation.set(x, y, z);
  }

  /**
   * state: idle / walk / run / jump / ride / swim
   * k: 0..1 归一化速度
   */
  update(state, dt, k = 0) {
    const b = this.b;
    this.t += dt;
    this.lean += ((state === 'run' ? 0.20 : state === 'walk' ? 0.06 : 0) - this.lean) * Math.min(1, 6 * dt);

    const pace = state === 'run' ? 7.2 + k * 2.2 : state === 'walk' ? 4.2 + k * 1.6 : 1.6;
    if (state === 'walk' || state === 'run') this.phase += dt * pace;
    else this.phase += dt * 1.4;

    const p = this.phase;
    const amp = state === 'run' ? 1.0 : state === 'walk' ? 0.62 : 0.06;
    const swing = Math.sin(p) * amp;

    // 躯干：跑步前倾 + 髋部左右扭
    this.set(b.hips, this.lean * 0.55, Math.sin(p) * 0.10 * amp, Math.sin(p * 2) * 0.02 * amp);
    this.set(b.spine, this.lean * 0.35, -Math.sin(p) * 0.06 * amp);
    this.set(b.spine1, this.lean * 0.25, 0);
    this.set(b.spine2, this.lean * 0.2, 0);

    // 头：保持水平，别跟着前倾
    this.set(b.head, -this.lean * 0.7 + Math.sin(p * 0.5) * 0.02, 0);

    if (state === 'ride') {
      // 骑车：腿弯、手往前够车把
      this.set(b.lUpLeg, -0.95, 0, 0.10);
      this.set(b.rUpLeg, -0.95, 0, -0.10);
      this.set(b.lLeg, 1.45);
      this.set(b.rLeg, 1.45);
      this.set(b.lFoot, 0.25);
      this.set(b.rFoot, 0.25);
      this.set(b.lArm, -1.15, 0, 0.18);
      this.set(b.rArm, -1.15, 0, -0.18);
      this.set(b.lForeArm, -0.35);
      this.set(b.rForeArm, -0.35);
      this.set(b.head, 0.02);
      return;
    }

    if (state === 'jump' || state === 'fall') {
      this.set(b.lUpLeg, -0.55, 0, 0.06);
      this.set(b.rUpLeg, -0.25, 0, -0.06);
      this.set(b.lLeg, 0.95);
      this.set(b.rLeg, 0.55);
      this.set(b.lArm, -1.5, 0, 0.35);
      this.set(b.rArm, -1.5, 0, -0.35);
      this.set(b.lForeArm, -0.5);
      this.set(b.rForeArm, -0.5);
      return;
    }

    if (state === 'swim') {
      const s = Math.sin(this.t * 3.0);
      const s2 = Math.sin(this.t * 3.0 + Math.PI);
      this.set(b.lArm, -2.3 + s * 0.8, 0, 0.35);
      this.set(b.rArm, -2.3 + s2 * 0.8, 0, -0.35);
      this.set(b.lForeArm, -0.6);
      this.set(b.rForeArm, -0.6);
      this.set(b.lUpLeg, s2 * 0.35, 0, 0.05);
      this.set(b.rUpLeg, s * 0.35, 0, -0.05);
      this.set(b.lLeg, 0.25);
      this.set(b.rLeg, 0.25);
      this.set(b.hips, 0, Math.sin(this.t * 1.5) * 0.08, 0);
      return;
    }

    if (state === 'idle') {
      // 站立：轻微呼吸 + 重心左右挪
      const br = Math.sin(this.t * 1.5) * 0.02;
      this.set(b.hips, 0, Math.sin(this.t * 0.5) * 0.03, Math.sin(this.t * 0.5) * 0.015);
      this.set(b.spine, -br, 0, 0);
      this.set(b.lUpLeg, 0.02, 0, 0.03);
      this.set(b.rUpLeg, -0.02, 0, -0.03);
      this.set(b.lLeg, 0.06);
      this.set(b.rLeg, 0.04);
      this.set(b.lArm, -0.06, 0, 0.08);
      this.set(b.rArm, -0.06, 0, -0.08);
      this.set(b.lForeArm, -0.18);
      this.set(b.rForeArm, -0.18);
      this.set(b.head, 0, Math.sin(this.t * 0.7) * 0.06, 0);
      return;
    }

    // 走 / 跑
    const kneeL = Math.max(0, Math.sin(p)) * (state === 'run' ? 1.5 : 0.9);
    const kneeR = Math.max(0, -Math.sin(p)) * (state === 'run' ? 1.5 : 0.9);

    this.set(b.lUpLeg, -swing * 0.9, 0, 0.03);
    this.set(b.rUpLeg, swing * 0.9, 0, -0.03);
    this.set(b.lLeg, kneeL);            // 后摆的腿屈膝
    this.set(b.rLeg, kneeR);
    this.set(b.lFoot, -kneeL * 0.35 + 0.05);
    this.set(b.rFoot, -kneeR * 0.35 + 0.05);

    // 手臂反相摆，跑步时肘部固定弯着
    const elbow = state === 'run' ? 1.15 : 0.28;
    this.set(b.lArm, swing * 0.7 + this.lean * 0.5, 0, 0.10);
    this.set(b.rArm, -swing * 0.7 + this.lean * 0.5, 0, -0.10);
    this.set(b.lForeArm, -elbow - Math.max(0, swing) * 0.25);
    this.set(b.rForeArm, -elbow - Math.max(0, -swing) * 0.25);
    this.set(b.lShoulder, 0, 0, swing * 0.06);
    this.set(b.rShoulder, 0, 0, -swing * 0.06);
  }
}