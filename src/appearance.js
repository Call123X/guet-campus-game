// 外观：换衣服颜色、发型、肤色、身高、背包——"捏人"的最小可用版本
// 所有选择都写进存档，下次进来还是这个样子
import * as THREE from 'three';

// 可切换的角色（都是 CC0，Quaternius 那套）
export const CHARACTERS = [
  { id: 'classic', name: '经典小人', procedural: true },
  { id: 'casual2', name: '休闲男 A', file: 'Casual2_Male.fbx' },
  { id: 'casual', name: '休闲男 B', file: 'Casual_Male.fbx' },
  { id: 'casual3', name: '休闲男 C', file: 'Casual3_Male.fbx' },
  { id: 'student', name: '学生妹', file: 'Casual2_Female.fbx' },
  { id: 'student2', name: '学生妹 B', file: 'Casual3_Female.fbx' },
  { id: 'realistic', name: '写实男', file: 'BaldMan_Painted_Rigged.fbx', rig: true },
];

export const DEFAULT_LOOK = {
  character: 1,   // 默认休闲男 A（学生）
  skin: 1,      // 肤色索引
  hair: 0,      // 发型索引
  shirt: 0,     // 上衣颜色索引
  pants: 2,     // 裤子颜色索引
  shoes: 0,     // 鞋色索引
  height: 2,    // 身高档位（默认 176cm）
  head: 1,      // 头身比（默认 7 头身，和行人一致）
};

export const PALETTE = {
  skin: [
    { name: '白皙', color: '#f3d0b0' },
    { name: '自然', color: '#e8b48c' },
    { name: '小麦', color: '#d79e74' },
    { name: '深', color: '#bf8258' },
    { name: '古铜', color: '#a06a45' },
  ],
  hair: [
    { name: '黑色短发', color: '#161210' },
    { name: '深棕', color: '#3a2517' },
    { name: '栗色', color: '#5b3520' },
    { name: '挑染亚麻', color: '#8a6b46' },
    { name: '光头', color: '#000000', bald: true },
  ],
  shirt: [
    { name: '白色', color: '#f0f0ec' },
    { name: '藏青', color: '#2b3a55' },
    { name: '雾霾蓝', color: '#5c86a8' },
    { name: '砖红', color: '#a8412f' },
    { name: '军绿', color: '#4a5c3a' },
    { name: '姜黄', color: '#c99a2e' },
    { name: '黑', color: '#23262a' },
    { name: '藕粉', color: '#c78b95' },
  ],
  pants: [
    { name: '浅牛仔', color: '#6d8bb0' },
    { name: '深牛仔', color: '#324a6b' },
    { name: '黑', color: '#25282c' },
    { name: '卡其', color: '#a08a63' },
    { name: '灰', color: '#6b6f74' },
  ],
  shoes: [
    { name: '白', color: '#ecebe6' },
    { name: '黑', color: '#26282b' },
    { name: '灰蓝', color: '#5a6b7c' },
    { name: '橙', color: '#c85a2a' },
  ],
  height: [
    { name: '160 cm', k: 0.91 },
    { name: '168 cm', k: 0.955 },
    { name: '176 cm', k: 1.0 },
    { name: '184 cm', k: 1.045 },
  ],
  // 头身比：Quaternius 原模型约 4.3 头身，缩到真人比例
  head: [
    { name: '卡通（5 头身）', k: 0.78 },
    { name: '标准（7 头身）', k: 0.60 },
    { name: '修长（8 头身）', k: 0.52 },
  ],
};

const pick = (list, i) => list[((i % list.length) + list.length) % list.length];

/**
 * 按材质名把颜色刷上去。
 * Quaternius 这套模型的材质就叫 Skin / Face / Shirt / Pants / Belt / Hair。
 */
export function applyLook(root, look = DEFAULT_LOOK) {
  const L = { ...DEFAULT_LOOK, ...look };
  const skin = pick(PALETTE.skin, L.skin).color;
  const hair = pick(PALETTE.hair, L.hair);
  const shirt = pick(PALETTE.shirt, L.shirt);
  const pants = pick(PALETTE.pants, L.pants);
  const shoes = pick(PALETTE.shoes, L.shoes);

  const done = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (done.has(m)) continue;
      done.add(m);
      const n = (m.name || '').toLowerCase();
      if (n.includes('hair')) {
        m.color.set(hair.color);
        m.visible = !hair.bald;
      } else if (n.includes('face') || n.includes('skin')) {
        m.color.set(skin);
      } else if (n.includes('shirt')) {
        m.color.set(shirt.color);
      } else if (n.includes('pants')) {
        m.color.set(pants.color);
      } else if (n.includes('belt')) {
        m.color.set('#2c2118');
      } else if (n.includes('shoe')) {
        m.color.set(shoes.color);
      } else {
        // 没有命名的材质，按肤色处理，别留成黑的
        if (m.color && m.color.r < 0.12) m.color.set(skin);
      }
      m.roughness = 0.85;
      m.metalness = 0;
      m.needsUpdate = true;
    }
  });

  // 头身比：缩放 Head 骨骼，绕脖子关节缩，所以不会浮起来
  applyHeadScale(root, pick(PALETTE.head, L.head).k);

  // 身高
  const k = pick(PALETTE.height, L.height).k;
  const base = root.userData.baseScale || root.scale.y;
  root.userData.baseScale = base;
  root.scale.setScalar(base * k);
  return L;
}

/** 循环切换某一项，返回新的 look */
export function cycle(look, key, dir = 1) {
  const list = PALETTE[key];
  if (!list) return look;
  const next = { ...look };
  next[key] = (((look[key] ?? 0) + dir) % list.length + list.length) % list.length;
  return next;
}

export function describe(look, key) {
  if (key === 'character') return CHARACTERS[((look.character ?? 0) % CHARACTERS.length + CHARACTERS.length) % CHARACTERS.length].name;
  const item = pick(PALETTE[key], look[key] ?? 0);
  return item && item.name ? item.name : String(item);
}

/** 缩放头骨（以及一点脖子），让头身比接近真人 */
export function applyHeadScale(root, k = 0.6) {
  let head = null, neck = null;
  root.traverse(o => {
    if (!o.isBone) return;
    if (!head && /^head$/i.test(o.name)) head = o;
    if (!neck && /^neck$/i.test(o.name)) neck = o;
  });
  if (head) {
    if (!head.userData.baseScale) head.userData.baseScale = head.scale.x || 1;
    head.scale.setScalar(head.userData.baseScale * k);
  }
  if (neck) {
    if (!neck.userData.baseScale) neck.userData.baseScale = neck.scale.x || 1;
    neck.scale.setScalar(neck.userData.baseScale * (0.72 + k * 0.46));
  }
  return k;
}
