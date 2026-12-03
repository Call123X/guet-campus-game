// 贴图加载与合成
// 素材来源：Poly Haven（CC0，可商用免署名）
//   Grass008(ambientCG) / asphalt_02 / concrete_tiles_02 / grey_plaster_02 / concrete_wall_001 / gravel_floor_02
import * as THREE from 'three';

const BASE = './assets/tex/';

let _aniso = 4;

function load(loader, file, srgb) {
  return new Promise((res, rej) => {
    loader.load(BASE + file, t => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = _aniso;
      res(t);
    }, undefined, err => rej(new Error('贴图加载失败: ' + file)));
  });
}

// 把图片按 cover 方式铺满画布
function drawCover(g, img, S) {
  const iw = img.width, ih = img.height;
  const s = Math.max(S / iw, S / ih);
  const w = iw * s, h = ih * s;
  g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
}

/**
 * 用真实墙面照片 + 程序化窗户合成一张"一层楼×3.6m"的立面贴图。
 * UV 约定：u = 沿墙累计长度 / 3.6，v = 楼层数，所以一格 = 一扇窗。
 */
const FACADE_DEFAULTS = {
  tint: '#d8dde2', tintAlpha: 0.2,
  // 国内教学楼的窗框基本都是深色铝合金，不是浅色
  frame: '#6e7276', mullion: '#5d6165',
  transom: false, wx0: 0.2, wx1: 0.8, wy0: 0.24, wy1: 0.74,
  tile: 0,      // 瓷砖分格：0 = 不画；48 = 每格 48px（约 0.34m）
  ac: false,    // 是否画空调外机
  sill: true,   // 窗台
};

function facade(wallTex, rawOpt) {
  const opt = { ...FACADE_DEFAULTS, ...rawOpt };
  const S = 512;
  const day = document.createElement('canvas');
  day.width = day.height = S;
  const g = day.getContext('2d');
  drawCover(g, wallTex.image, S);

  // 调色：让不同楼种有点区别
  g.globalAlpha = opt.tintAlpha;
  g.fillStyle = opt.tint;
  g.fillRect(0, 0, S, S);
  g.globalAlpha = 1;

  // 外墙瓷砖：一格一格的色差 + 砖缝，国内教学楼最常见的做法
  if (opt.tile > 0) {
    const T = opt.tile;
    for (let ty = 0; ty < S; ty += T) {
      for (let tx = 0; tx < S; tx += T) {
        // 用坐标做稳定的伪随机，保证每次生成一样
        const h = Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453;
        const r = h - Math.floor(h);
        g.fillStyle = r > 0.5 ? 'rgba(255,255,255,0.055)' : 'rgba(0,0,0,0.045)';
        g.fillRect(tx, ty, T, T);
      }
    }
    g.strokeStyle = 'rgba(0,0,0,0.13)';
    g.lineWidth = 1;
    g.beginPath();
    for (let ty = 0; ty <= S; ty += T) { g.moveTo(0, ty + 0.5); g.lineTo(S, ty + 0.5); }
    for (let tx = 0; tx <= S; tx += T) { g.moveTo(tx + 0.5, 0); g.lineTo(tx + 0.5, S); }
    g.stroke();
    // 砖缝高光，让墙面有立体感
    g.strokeStyle = 'rgba(255,255,255,0.10)';
    g.beginPath();
    for (let ty = 0; ty <= S; ty += T) { g.moveTo(0, ty + 1.5); g.lineTo(S, ty + 1.5); }
    g.stroke();
  }

  // 楼层分隔线（楼板）
  g.fillStyle = 'rgba(0,0,0,0.10)';
  g.fillRect(0, S - 10, S, 10);
  g.fillStyle = 'rgba(255,255,255,0.06)';
  g.fillRect(0, S - 12, S, 2);

  const wx = S * opt.wx0, ww = S * (opt.wx1 - opt.wx0);
  const wy = S * opt.wy0, wh = S * (opt.wy1 - opt.wy0);
  const frame = Math.max(4, S * 0.012);

  // 窗框（水泥/铝合金）
  g.fillStyle = opt.frame;
  g.fillRect(wx - frame, wy - frame, ww + frame * 2, wh + frame * 2);

  // 玻璃：上亮下暗，模拟反射天空
  const glass = g.createLinearGradient(0, wy, 0, wy + wh);
  glass.addColorStop(0, '#dbe9f4');
  glass.addColorStop(0.35, '#a9c2d4');
  glass.addColorStop(0.62, '#7e97ab');
  glass.addColorStop(1, '#6a8194');
  g.fillStyle = glass;
  g.fillRect(wx, wy, ww, wh);

  // 斜向高光
  g.save();
  g.beginPath();
  g.rect(wx, wy, ww, wh);
  g.clip();
  const hi = g.createLinearGradient(wx, wy + wh, wx + ww, wy);
  hi.addColorStop(0, 'rgba(255,255,255,0)');
  hi.addColorStop(0.45, 'rgba(255,255,255,0.30)');
  hi.addColorStop(0.55, 'rgba(255,255,255,0.10)');
  hi.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = hi;
  g.fillRect(wx, wy, ww, wh);

  // 窗内深色的一小块（室内）
  g.fillStyle = 'rgba(20,28,36,0.35)';
  g.fillRect(wx, wy + wh * 0.62, ww, wh * 0.38);
  g.restore();

  // 中挺 + 横挺
  g.fillStyle = opt.mullion;
  g.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
  if (opt.transom) g.fillRect(wx, wy + wh * 0.28, ww, 2.5);

  // 窗台 + 上沿阴影
  if (opt.sill) {
    g.fillStyle = 'rgba(255,255,255,0.20)';
    g.fillRect(wx - frame - 2, wy + wh + frame, ww + frame * 2 + 4, 3);
    g.fillStyle = 'rgba(0,0,0,0.26)';
    g.fillRect(wx - frame, wy + wh + frame + 3, ww + frame * 2, 5);
  }
  g.fillStyle = 'rgba(0,0,0,0.12)';
  g.fillRect(wx - frame, wy - frame - 3, ww + frame * 2, 3);

  // 空调外机：挂在窗户右下角，宿舍楼很常见
  if (opt.ac) {
    const aw = S * 0.085, ah = S * 0.062;
    const ax = Math.min(S - aw - 6, wx + ww + frame + 2);
    const ay = wy + wh - ah + 2;
    g.fillStyle = '#c9c7c2';
    g.fillRect(ax, ay, aw, ah);
    g.strokeStyle = 'rgba(0,0,0,0.38)';
    g.lineWidth = 2;
    g.strokeRect(ax, ay, aw, ah);
    // 出风格栅
    g.strokeStyle = 'rgba(90,90,90,0.55)';
    g.lineWidth = 1.2;
    for (let i = 1; i < 5; i++) {
      g.beginPath();
      g.moveTo(ax + 3, ay + (ah / 5) * i);
      g.lineTo(ax + aw - 3, ay + (ah / 5) * i);
      g.stroke();
    }
    // 排水管
    g.fillStyle = 'rgba(120,120,120,0.7)';
    g.fillRect(ax + aw + 2, ay, 3, ah + S * 0.10);
  }

  // 侧墙阴影，让窗洞看起来是凹进去的
  g.fillStyle = 'rgba(0,0,0,0.16)';
  g.fillRect(wx, wy, 4, wh);
  g.fillStyle = 'rgba(255,255,255,0.10)';
  g.fillRect(wx + ww - 4, wy, 4, wh);

  const dayTex = new THREE.CanvasTexture(day);
  dayTex.colorSpace = THREE.SRGBColorSpace;
  dayTex.wrapS = dayTex.wrapT = THREE.MirroredRepeatWrapping;
  dayTex.anisotropy = _aniso;

  // 夜间发光贴图：只有窗户亮
  const night = document.createElement('canvas');
  night.width = night.height = S;
  const n = night.getContext('2d');
  n.fillStyle = '#000000';
  n.fillRect(0, 0, S, S);
  const warm = n.createLinearGradient(0, wy, 0, wy + wh);
  warm.addColorStop(0, '#ffe3b0');
  warm.addColorStop(1, '#ffb265');
  n.fillStyle = warm;
  n.fillRect(wx, wy, ww, wh);
  n.fillStyle = 'rgba(0,0,0,0.45)';
  n.fillRect(wx + ww / 2 - 1.5, wy, 3, wh);
  if (opt.transom) n.fillRect(wx, wy + wh * 0.28, ww, 2.5);
  const nightTex = new THREE.CanvasTexture(night);
  nightTex.colorSpace = THREE.SRGBColorSpace;
  nightTex.wrapS = nightTex.wrapT = THREE.MirroredRepeatWrapping;

  return { day: dayTex, night: nightTex };
}

/** 读取 data/facades.json 里的立面预设；失败就用内置两套 */
export async function loadFacadePresets() {
  const fallback = [
    { id: 'facadeA', label: '公共教学楼', wall: 'grey_plaster_02-diff.jpg' },
    { id: 'facadeB', label: '宿舍', wall: 'concrete_wall_001-diff.jpg' },
  ];
  try {
    const r = await fetch('./data/facades.json?v=' + Date.now());
    const j = await r.json();
    const list = Array.isArray(j.presets) ? j.presets.filter((x) => x && x.id) : [];
    return list.length ? list : fallback;
  } catch (e) {
    return fallback;
  }
}

export async function loadTextures(renderer, presets = null) {
  _aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const L = new THREE.TextureLoader();
  L.setCrossOrigin('anonymous');

  // 2K 贴图优先；文件缺失时自动退回 512 的老图，不会白屏
  const pick2k = async (preferred, fallback, srgb) => {
    try { return await load(L, preferred, srgb); }
    catch (e) { return load(L, fallback, srgb); }
  };

  const [grass, grassN, asphalt, asphaltN, asphaltR, paver, paverN, paverR, plaster, wallC, roof] = await Promise.all([
    load(L, 'grass-diff.jpg', true),
    load(L, 'grass-nor.jpg', false),
    pick2k('road-asphalt-2k.jpg', 'asphalt_02-diff.jpg', true),
    pick2k('road-asphalt-2k-nor.jpg', 'asphalt_02-nor.jpg', false),
    pick2k('road-asphalt-2k-rough.jpg', 'asphalt_02-diff.jpg', false),
    pick2k('pave-tile-2k.jpg', 'concrete_tiles_02-diff.jpg', true),
    pick2k('pave-tile-2k-nor.jpg', 'concrete_tiles_02-nor.jpg', false),
    pick2k('pave-tile-2k-rough.jpg', 'concrete_tiles_02-diff.jpg', false),
    load(L, 'grey_plaster_02-diff.jpg', true),
    load(L, 'concrete_wall_001-diff.jpg', true),
    load(L, 'gravel_floor_02-diff.jpg', true),
  ]);

  // 立面预设：由 data/facades.json 定义；没有文件时用内置两套
  const list = presets && presets.length ? presets : [
    { id: 'facadeA', label: '公共教学楼', wall: 'grey_plaster_02-diff.jpg', tint: '#cfd6da',
      tintAlpha: 0.18, frame: '#b9b5ab', mullion: '#8d8a82', transom: true,
      wx0: 0.18, wx1: 0.82, wy0: 0.24, wy1: 0.74 },
    { id: 'facadeB', label: '宿舍', wall: 'concrete_wall_001-diff.jpg', tint: '#e6d3b4',
      tintAlpha: 0.28, frame: '#c8c2b4', mullion: '#9a948a', transom: false,
      wx0: 0.26, wx1: 0.74, wy0: 0.26, wy1: 0.72 },
  ];

  // 每个预设用到的墙面图去重加载
  const wallFiles = [...new Set(list.map((p2) => p2.wall).filter(Boolean))];
  const wallTextures = {};
  await Promise.all(wallFiles.map(async (f) => {
    try { wallTextures[f] = await load(L, f, true); }
    catch (e) { wallTextures[f] = plaster; }
  }));

  const facades = {};
  for (const p2 of list) {
    if (!p2.id) continue;
    const wallTex = wallTextures[p2.wall] || plaster;
    facades[p2.id] = facade(wallTex, p2);
    facades[p2.id].label = p2.label || p2.id;
  }

  const ids = Object.keys(facades);
  const facadeA = facades.facadeA || facades[ids[0]];
  const facadeB = facades.facadeB || facadeA;

  return { grass, grassN, asphalt, asphaltN, asphaltR, paver, paverN, paverR, roof, facadeA, facadeB, facades };
}