// HUD：小地图 / 大地图、建筑名标签、天空
import * as THREE from 'three';

/* ------------------------------------------------------------ 天空 */
/**
 * 天空：天顶蓝 → 地平线灰白，加一个太阳盘和光晕。
 * 直接输出显示色（不走色调映射），这样颜色可控，
 * 不然 Preetham 那种 HDR 天光在 ACES 下会整片过曝成白。
 */
export function makeSky() {
  const uniforms = {
    topColor: { value: new THREE.Color('#3f7fc4') },
    bottomColor: { value: new THREE.Color('#cfdcea') },
    sunColor: { value: new THREE.Color('#fff2d6') },
    sunDir: { value: new THREE.Vector3(0.48, 0.8, 0.32).normalize() },
    sunPower: { value: 1.0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDir = wp.xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 topColor, bottomColor, sunColor, sunDir;
      uniform float sunPower;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        // 天顶到地平线的过渡，0.55 次方近似大气散射的手感
        vec3 col = mix(bottomColor, topColor, pow(h, 0.55));
        float sd = max(dot(d, normalize(sunDir)), 0.0);
        col += sunColor * pow(sd, 1200.0) * 1.6 * sunPower;   // 日面
        col += sunColor * pow(sd, 8.0) * 0.10 * sunPower;      // 光晕
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(7800, 32, 20), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.userData.uniforms = uniforms;
  return sky;
}

/* ------------------------------------------------------- 地图底图 */
export function buildMinimapCanvas(data, size = 2048) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of data.meta.campus) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const pad = 60;
  minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
  const span = Math.max(maxX - minX, maxZ - minZ);
  const scale = size / span;
  const ox = (size - (maxX - minX) * scale) / 2;
  const oz = (size - (maxZ - minZ) * scale) / 2;
  const tx = x => ox + (x - minX) * scale;
  const tz = z => oz + (z - minZ) * scale;

  ctx.fillStyle = '#11170f';
  ctx.fillRect(0, 0, size, size);

  const path = (pts) => {
    ctx.beginPath();
    pts.forEach(([x, z], i) => i ? ctx.lineTo(tx(x), tz(z)) : ctx.moveTo(tx(x), tz(z)));
    ctx.closePath();
  };

  // 校园地块
  path(data.meta.campus);
  ctx.fillStyle = '#2b3a27';
  ctx.fill();

  for (const g of data.ground) {
    path(g.p);
    ctx.fillStyle = g.k === 'parking' ? '#3b3b36' : '#33462c';
    ctx.fill();
  }
  for (const p of data.pitches) {
    path(p.p);
    ctx.fillStyle = p.s === 'soccer' ? '#3f5c34' : '#4a4034';
    ctx.fill();
  }

  // 道路
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const r of data.roads) {
    if (r.k === 'river') continue;
    ctx.beginPath();
    r.p.forEach(([x, z], i) => i ? ctx.lineTo(tx(x), tz(z)) : ctx.moveTo(tx(x), tz(z)));
    ctx.strokeStyle = ['footway', 'path', 'steps', 'cycleway'].includes(r.k) ? '#4b4b45' : '#5c6064';
    ctx.lineWidth = Math.max(1.4, r.w * scale);
    ctx.stroke();
  }

  // 水面
  for (const w of data.water) {
    path(w.p);
    ctx.fillStyle = '#2a4b60';
    ctx.fill();
  }

  // 建筑
  for (const b of data.buildings) {
    path(b.p);
    ctx.fillStyle = '#8d9299';
    ctx.fill();
    if (b.library_photo) {
      ctx.strokeStyle = '#d9b26a';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  // 边界
  path(data.meta.campus);
  ctx.strokeStyle = '#8fa07a';
  ctx.lineWidth = 2;
  ctx.stroke();

  return { canvas: c, scale, tx, tz, minX, minZ };
}

/* --------------------------------------------------------- 地图控件 */
export class Minimap {
  constructor(el, mapData, { range = 200, min = 40, max = 1600, labels = [], pannable = false, allLabels = false } = {}) {
    this.el = el;
    this.labels = labels;
    this.pannable = pannable;
    // 大地图打开时要求把所有点位的名字都标出来，小地图仍然只标最近的几个
    this.allLabels = allLabels;
    this._labelCount = 0;
    this._textWidths = new Map();
    this.pan = { x: 0, z: 0 };
    this.ctx = el.getContext('2d');
    this.map = mapData;
    this.range = range;
    this.min = min;
    this.max = max;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.resize();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    this.w = r.width || 180;
    this.h = r.height || 180;
    this.el.width = Math.round(this.w * this.dpr);
    this.el.height = Math.round(this.h * this.dpr);
  }

  setRange(r) {
    this.range = Math.max(this.min, Math.min(this.max, r));
    return this.range;
  }

  zoom(factor) {
    return this.setRange(this.range * factor);
  }

  panBy(dxMeters, dzMeters) {
    if (!this.pannable) return;
    this.pan.x += dxMeters;
    this.pan.z += dzMeters;
  }

  recenter() {
    this.pan.x = 0;
    this.pan.z = 0;
  }

  draw(player, camYaw) {
    const { ctx, map } = this;
    const W = this.w, H = this.h;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#0b100d';
    ctx.fillRect(0, 0, W, H);

    // 视野中心 = 玩家 + 拖动偏移
    const cwx = player.pos.x + this.pan.x;
    const cwz = player.pos.z + this.pan.z;
    const src = this.range * map.scale;
    const cx = map.tx(cwx) - src / 2;
    const cy = map.tz(cwz) - src / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(map.canvas, cx, cy, src, src, 0, 0, W, H);

    // 玩家在屏幕上的位置（拖动后会偏离中心）
    const px = W / 2 + ((player.pos.x - cwx) / this.range) * W;
    const py = H / 2 + ((player.pos.z - cwz) / this.range) * W;

    // 地图坐标系：x 向右 = 东，y 向下 = 南。
    // 世界里的方向 (dx, dz) 画到画布上就是 (dx, dz)，角度 = atan2(dz, dx)。
    //
    // 视野锥 = 相机朝向：相机在玩家身后的 (sin, cos) * dist 处，
    // 所以相机看向 ( -sin(camYaw), -cos(camYaw) )。
    const camA = Math.atan2(-Math.cos(camYaw), -Math.sin(camYaw));
    this._camA = camA;   // 调试用：方便外部检查朝向算得对不对
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, Math.min(W, H) * 0.4, camA - 0.55, camA + 0.55);
    ctx.closePath();
    ctx.fillStyle = 'rgba(120,200,255,0.12)';
    ctx.fill();
    // 中间一根细线，指向正前方
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.cos(camA) * Math.min(W, H) * 0.34, py + Math.sin(camA) * Math.min(W, H) * 0.34);
    ctx.strokeStyle = 'rgba(150,215,255,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 玩家
    const k = Math.max(0.8, Math.min(2.2, W / 180));
    // 人物朝向：模型朝 +z，即世界方向 ( sin(yaw), cos(yaw) )；
    // 箭头几何本身朝上（画布角度 -90°），所以转 bodyA + 90°。
    const bodyA = Math.atan2(Math.cos(player.yaw), Math.sin(player.yaw));
    this._bodyA = bodyA;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(bodyA + Math.PI / 2);
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fillStyle = '#ffd166';
    ctx.strokeStyle = '#141414';
    ctx.lineWidth = 1.2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 地名（跟示意图一样直接标在图上）
    this.drawLabels(ctx, cwx, cwz, W);

    // 比例尺
    this.drawScale(ctx, W, H);

    // 指北
    ctx.fillStyle = 'rgba(255,255,255,0.62)';
    ctx.font = `600 ${Math.round(Math.max(10, W / 16))}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('N', W - 14, 18);
    ctx.beginPath();
    ctx.moveTo(W - 14, 21);
    ctx.lineTo(W - 18, 30);
    ctx.lineTo(W - 10, 30);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  /* 标签优先级：校门/图书馆/广场先排，宿舍楼最后 */
  static labelRank(k) {
    switch (k) {
      case 'gate': return 0;
      case 'library': return 1;
      case 'square': return 2;
      case 'statue': case 'stone': return 3;
      case 'bridge': return 4;
      case 'park': return 5;
      case 'pitch': case 'sports': return 6;
      case 'place': return 8;
      default: return 7;
    }
  }

  textWidth(ctx, text) {
    const key = ctx.font + '|' + text;
    let w = this._textWidths.get(key);
    if (w === undefined) {
      w = ctx.measureText(text).width;
      if (this._textWidths.size > 600) this._textWidths.clear();
      this._textWidths.set(key, w);
    }
    return w;
  }

  drawLabels(ctx, cwx, cwz, W) {
    if (!this.labels || !this.labels.length) return;
    const half = this.range / 2;
    const px = W / 2, py = this.h / 2;
    const show = [];
    for (const l of this.labels) {
      if (!l.n) continue;
      const dx = l.x - cwx, dz = l.z - cwz;
      if (Math.abs(dx) > half * 0.94 || Math.abs(dz) > half * 0.94) continue;
      show.push({ l, sx: px + (dx / this.range) * W, sy: py + (dz / this.range) * W, d: dx * dx + dz * dz });
    }
    if (!this.allLabels) {
      // 小地图：只留最近的 16 个，避免糊成一片
      if (show.length > 16) {
        show.sort((a, b) => a.d - b.d);
        show.length = 16;
      }
    } else {
      // 大地图：全部标出来，按重要性 + 距离排序，先放重要的
      show.sort((a, b) => {
        const ra = Minimap.labelRank(a.l.k), rb = Minimap.labelRank(b.l.k);
        if (ra !== rb) return ra - rb;
        return a.d - b.d;
      });
    }

    // 字号跟着地图尺寸走：大地图 680px 用 11px，缩到 320px 时降到 9px，避免糊成一团
    const fontSize = this.allLabels
      ? Math.max(9, Math.min(13, Math.round(W / 58)))
      : (this.range < 260 ? 11 : 10);
    ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    // 已占用的矩形，用来做防重叠（只影响摆放位置，不影响"是否显示"）
    const placed = [];
    const overlaps = (x0, y0, x1, y1) => {
      for (const r of placed) {
        if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true;
      }
      return false;
    };
    // 候选位置：正上方优先，再左右、再下方
    const offs = this.allLabels
      ? [[0, -11], [0, 11], [0, -21], [0, 21], [0, -31]]
      : [[0, 0]];

    let drawn = 0;
    for (const s of show) {
      const t = s.l.n;
      const tw = this.textWidth(ctx, t);
      const th = fontSize + 2;
      let bx = s.sx, by = s.sy, found = false;
      for (const [ox, oy] of offs) {
        const cx0 = s.sx - tw / 2 + ox, cy0 = s.sy - th / 2 + oy;
        if (cx0 < 1 || cx0 + tw > W - 1 || cy0 < 1 || cy0 + th > this.h - 1) continue;
        if (!overlaps(cx0, cy0, cx0 + tw, cy0 + th)) {
          bx = s.sx + ox; by = s.sy + oy; found = true;
          placed.push([cx0, cy0, cx0 + tw, cy0 + th]);
          break;
        }
      }
      if (!found) {
        // 实在挤不下也要画出来：用户要求大地图上名称一个都不能少
        bx = s.sx; by = s.sy - 11;
        placed.push([bx - tw / 2, by - th / 2, bx + tw / 2, by + th / 2]);
      }

      // 点位小圆点，标在真实位置
      if (this.allLabels) {
        ctx.beginPath();
        ctx.arc(s.sx, s.sy, 1.6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,209,102,0.85)';
        ctx.fill();
      }

      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.strokeText(t, bx, by);
      ctx.fillStyle = s.l.k === 'library' ? '#ffd166' : 'rgba(236,243,248,0.95)';
      ctx.fillText(t, bx, by);
      drawn++;
    }
    this._labelCount = drawn;
  }

  // 进楼之后小地图换成一张示意图
  drawIndoor(name) {
    const { ctx } = this;
    const W = this.w, H = this.h;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#11161b';
    ctx.fillRect(0, 0, W, H);

    const pad = W * 0.16;
    const x0 = pad, x1 = W - pad, y0 = H * 0.26, y1 = H * 0.82;
    const cx0 = W / 2 - W * 0.08, cx1 = W / 2 + W * 0.08;
    // 走廊
    ctx.fillStyle = '#232c34';
    ctx.fillRect(cx0, y0, cx1 - cx0, y1 - y0);
    // 房间
    ctx.fillStyle = '#1b232a';
    const rows = 5;
    for (let i = 0; i < rows; i++) {
      const yy = y0 + (y1 - y0) * (i / rows) + 2;
      const hh = (y1 - y0) / rows - 4;
      ctx.fillRect(x0, yy, cx0 - x0 - 2, hh);
      ctx.fillRect(cx1 + 2, yy, x1 - cx1 - 2, hh);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeRect(cx0, y0, cx1 - cx0, y1 - y0);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#9fb0bf';
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText('室内 · 示意', W / 2, y0 - 8);
    ctx.fillStyle = '#eef3f7';
    ctx.font = '600 13px "PingFang SC", system-ui, sans-serif';
    ctx.fillText(name, W / 2, H - 14);
    ctx.restore();
  }

  drawScale(ctx, W, H) {
    const metersPerPx = this.range / W;
    const nice = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
    // 取"能放进 1/3 宽度"的最长刻度
    let label = nice[0];
    for (let i = nice.length - 1; i >= 0; i--) {
      if (nice[i] / metersPerPx <= W * 0.3) { label = nice[i]; break; }
    }
    const px = label / metersPerPx;
    const x0 = 12, y0 = H - 14;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 4);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + px, y0);
    ctx.lineTo(x0 + px, y0 - 4);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(label >= 1000 ? (label / 1000) + ' km' : label + ' m', x0, y0 - 8);
  }
}

/* ----------------------------------------------------- 建筑名标签 */
export class LabelLayer {
  constructor(scene, labels, { maxVisible = 10, range = 170 } = {}) {
    this.scene = scene;
    this.items = [];
    this.maxVisible = maxVisible;
    this.range = range;
    this.enabled = true;

    const list = labels.filter(l => l.h > 3).slice(0, 160);
    for (const l of list) {
      const sprite = makeLabelSprite(l.n);
      sprite.position.set(l.x, l.h + 7, l.z);
      sprite.visible = false;
      scene.add(sprite);
      this.items.push({ l, sprite, d2: 0 });
    }
  }

  toggle() {
    this.enabled = !this.enabled;
    if (!this.enabled) for (const it of this.items) it.sprite.visible = false;
    return this.enabled;
  }

  update(player) {
    if (!this.enabled) return;
    for (const it of this.items) {
      const dx = it.l.x - player.pos.x, dz = it.l.z - player.pos.z;
      it.d2 = dx * dx + dz * dz;
    }
    const sorted = this.items.slice().sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < sorted.length; i++) {
      const it = sorted[i];
      const show = i < this.maxVisible && it.d2 < this.range * this.range;
      it.sprite.visible = show;
      if (show) {
        const d = Math.sqrt(it.d2);
        it.sprite.material.opacity = Math.min(1, Math.max(0, (this.range - d) / 40));
      }
    }
  }
}

function makeLabelSprite(text) {
  const pad = 12;
  const fs = 34;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `600 ${fs}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
  const h = fs + pad * 1.3;
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.font = `600 ${fs}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
  g.fillStyle = 'rgba(12,18,24,0.72)';
  roundRect(g, 0, 0, w, h, 10);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.18)';
  g.lineWidth = 2;
  roundRect(g, 1, 1, w - 2, h - 2, 10);
  g.stroke();
  g.fillStyle = '#f2f6f9';
  g.textBaseline = 'middle';
  g.fillText(text, pad, h / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false, depthWrite: false, opacity: 1,
  });
  const s = new THREE.Sprite(mat);
  const scale = 0.018;
  s.scale.set(w * scale, h * scale, 1);
  s.renderOrder = 20;
  return s;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}