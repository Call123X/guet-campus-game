// 真实人物：加载 rigged glTF（CC0），用骨骼动画驱动
// 模型放 assets/avatar/，找不到就退回程序化小人，不影响游戏能玩
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { RigAnimator } from './rig.js';

const CLIP_PATTERNS = {
  idle: [/idle/i, /stand/i, /breath/i],
  walk: [/walk/i],
  run: [/run/i, /jog/i, /sprint/i],
  jump: [/jump/i, /fall/i, /inair/i],
};

function pickClip(clips, kind) {
  const pats = CLIP_PATTERNS[kind] || [];
  for (const p of pats) {
    const hits = clips.filter(c => p.test(c.name));
    if (!hits.length) continue;
    // "CharacterArmature|Walk_Carry" 也匹配 /walk/，所以要挑最短的同名片段
    const short = (n) => n.split('|').pop().replace(/[^a-z]/gi, '').toLowerCase();
    hits.sort((a, b) => short(a.name).length - short(b.name).length);
    return hits[0];
  }
  return null;
}

/**
 * 骨骼人物控制器。
 * 对外只暴露 update(state, dt, speed)，和程序化小人的 animate() 对齐。
 */
export class Avatar {
  constructor(root, clips, opts = {}) {
    this.root = root;
    this.clips = clips;
    this.mixer = new THREE.AnimationMixer(root);
    this.actions = {};
    this.current = null;
    this.scale = opts.scale || 1;
    this.ridePose = opts.ridePose || null;
    this.speed = 0;

    for (const kind of ['idle', 'walk', 'run', 'jump']) {
      const clip = pickClip(clips, kind);
      if (!clip) continue;
      const action = this.mixer.clipAction(clip);
      action.loop = kind === 'jump' ? THREE.LoopOnce : THREE.LoopRepeat;
      action.clampWhenFinished = kind === 'jump';
      this.actions[kind] = action;
    }
    // 没有跑步片段（Quaternius 那套只有 Walk），就用走路加速
    if (!this.actions.run && this.actions.walk) {
      this.actions.run = this.actions.walk;
      this.runIsWalk = true;
    }
    // 一个都没有就退化成静态站姿
    if (!this.actions.idle && clips.length) {
      this.actions.idle = this.mixer.clipAction(clips[0]);
    }
    this._play('idle');

    root.traverse(o => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
        // glTF 的材质常常缺 mipmap 或色彩空间设置，这里统一修一下
        if (o.material?.map) o.material.map.anisotropy = 4;
      }
    });
  }

  _play(kind, fade = 0.18) {
    const next = this.actions[kind];
    if (!next || next === this.current) return;
    next.reset().setEffectiveWeight(1).fadeIn(fade).play();
    if (this.current) this.current.fadeOut(fade);
    this.current = next;
  }

  /**
   * state: 'idle' | 'walk' | 'run' | 'jump' | 'ride' | 'swim'
   */
  update(state, dt, normalizedSpeed = 0) {
    this.mixer.update(dt);
    this.speed = normalizedSpeed;

    if (state === 'jump') {
      this._play('jump', 0.08);
      return;
    }
    if (state === 'ride') {
      // 车上没有骑车动画，就用站姿并把腿收起来（见 applyRideBones）
      this._play('idle', 0.2);
      this.applyRidePose();
      return;
    }
    this.clearRidePose();

    if (normalizedSpeed > 0.55 && !this.runIsWalk) this._play('run');
    else if (normalizedSpeed > 0.08) this._play('walk');
    else this._play('idle');

    // 步频跟着速度走
    const act = this.current;
    if (act) {
      let rate = 1;
      if (act === this.actions.walk) {
        // 用走路当跑步时，跑起来把步子加快
        rate = this.runIsWalk
          ? 0.85 + normalizedSpeed * (normalizedSpeed > 0.55 ? 1.35 : 0.55)
          : 0.7 + normalizedSpeed * 0.8;
      } else if (act === this.actions.run) rate = 0.8 + normalizedSpeed * 0.5;
      act.setEffectiveTimeScale(rate);
    }
  }

  /* 找不到骑行动画时，直接把腿上相关的骨骼掰弯 */
  applyRidePose() {
    if (!this.ridePose) this.ridePose = collectLegBones(this.root);
    for (const { thigh, shin, splay } of this.ridePose) {
      thigh.rotation.x = -0.95;
      if (shin) shin.rotation.x = 1.45;
      if (splay) thigh.rotation.z = splay;
    }
  }

  clearRidePose() {
    if (!this.ridePose) return;
    for (const { thigh, shin } of this.ridePose) {
      thigh.rotation.x = 0;
      if (shin) shin.rotation.x = 0;
    }
  }
}

// 按名字猜大腿/小腿骨骼，找不到就返回空
function collectLegBones(root) {
  const out = [];
  const find = (re) => {
    let m = null;
    root.traverse(o => { if (!m && o.isBone && re.test(o.name)) m = o; });
    return m;
  };
  const legs = [
    { side: /(l|left)/i, splay: 0.05 },
    { side: /(r|right)/i, splay: -0.05 },
  ];
  for (const L of legs) {
    const thigh = find(new RegExp('(up)?leg|thigh', 'i'));
    const shin = find(/leg.*(low|lower|shin)|calf|knee/i);
    if (thigh) out.push({ thigh, shin, splay: L.splay });
  }
  return out;
}

/** 载入 glTF 人物；失败返回 null，调用方回退到程序化小人 */
export async function loadAvatar(url, opts = {}) {
  const loader = new GLTFLoader();
  const gltf = await new Promise((res, rej) => loader.load(url, res, undefined, rej));
  const root = gltf.scene;
  const box = new THREE.Box3().setFromObject(root);
  const h = box.max.y - box.min.y;
  // 统一到 1.76m
  const k = (opts.height || 1.76) / (h || 1.76);
  root.scale.setScalar(k);
  root.position.y = -box.min.y * k;
  return new Avatar(root, gltf.animations || [], { ...opts, scale: k });
}

/* ------------------------------------------------------------------ */
/* 适配器：把 RigAnimator 包成 Player 期望的接口                        */
/* ------------------------------------------------------------------ */
export class SkeletalAvatar {
  constructor(rig) {
    this.rig = rig;
    this.root = rig.root;
    this.anim = new RigAnimator(rig.bones);
  }
  update(state, dt, k) { this.anim.update(state, dt, k); }
  applyRidePose() { /* 骨骼动画自己处理骑行姿势 */ }
  clearRidePose() { }
}


/**
 * 载入带动画片段的 FBX 人物（Quaternius 那套 32 骨骼，CC0）。
 * 返回的对象和 Avatar 接口一致，可以直接给 player.useSkeletalAvatar()。
 */
function boneSpan(root) {
  const v = new THREE.Vector3();
  let top = -Infinity, bottom = Infinity;
  root.traverse(o => {
    if (!o.isBone) return;
    o.getWorldPosition(v);
    if (/head|neck/i.test(o.name)) top = Math.max(top, v.y);
    if (/foot|toe/i.test(o.name)) bottom = Math.min(bottom, v.y);
  });
  return (top > -Infinity && bottom < Infinity) ? top - bottom : 0;
}

function groundToFeet(root) {
  const v = new THREE.Vector3();
  let bottom = Infinity;
  root.traverse(o => {
    if (!o.isBone) return;
    if (!/foot|toe/i.test(o.name)) return;
    o.getWorldPosition(v);
    bottom = Math.min(bottom, v.y);
  });
  // 脚踝骨在脚掌上方，抬一点点让鞋底贴地（0.012 是实测贴地的量）
  if (bottom < Infinity) root.position.y -= bottom - 0.012;
}

export async function loadClipAvatar(url, { height = 1.76 } = {}) {
  const loader = new FBXLoader();
  const obj = await new Promise((res, rej) => loader.load(url, res, undefined, rej));

  // 这套模型的包围盒不可靠（SkinnedMesh 的几何包围盒不含蒙皮变形），
  // 所以先粗缩一次，再用"脚骨 → 头顶骨"的真实世界高度校准。
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3());
  let k0 = height / (size.y || height);
  obj.scale.setScalar(k0);
  obj.updateMatrixWorld(true);
  const span = boneSpan(obj);
  if (span > 0.2) {
    obj.scale.setScalar(obj.scale.x * (height / span));
    obj.updateMatrixWorld(true);
  }
  groundToFeet(obj);

  obj.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.frustumCulled = false;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      m.roughness = 0.82;
      m.metalness = 0;
      m.needsUpdate = true;
    }
  });

  // 动画里带 Head/Neck 的 scale 轨道，每帧会把我们改的头身比刷回去，先剔掉
  const clips = (obj.animations || []).map(c => {
    const tracks = c.tracks.filter(t => !/(head|neck)\.scale$/i.test(t.name));
    return new THREE.AnimationClip(c.name, c.duration, tracks);
  });

  const av = new Avatar(obj, clips, { scale: obj.scale.x });
  av.hipHeight = findHipHeight(obj);
  return av;
}

function findHipHeight(root) {
  let hips = null;
  root.traverse(o => { if (!hips && o.isBone && /hips|upperleg|pelvis/i.test(o.name)) hips = o; });
  if (!hips) return 0.92;
  const v = new THREE.Vector3();
  hips.getWorldPosition(v);
  return v.y || 0.92;
}
