// 花江校区地图编辑器
// 纯 Canvas 2D 俯视图，直接编辑 data/campus.json，保存走 /api/campus
// 注意：不要 import world.js —— 它依赖 three，编辑器是纯 2D 用不上

/** 射线法判断点是否在多边形内 */
function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1];
    const xj = pts[j][0], zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/* ============================================================ 图层定义 */
const LAYERS = [
  { id: 'boundary', name: '校园边界', color: '#8fa07a', type: 'poly', fixed: 1 },
  { id: 'ground', name: '地块 / 草地', color: '#3c5232', type: 'poly' },
  { id: 'pitch', name: '球场', color: '#5d5041', type: 'poly' },
  { id: 'water', name: '水面', color: '#2f5b74', type: 'poly' },
  { id: 'road', name: '道路', color: '#8a9098', type: 'line' },
  { id: 'building', name: '建筑', color: '#9aa0a8', type: 'poly' },
  { id: 'label', name: '标注', color: '#d9b26a', type: 'point' },
];
const LAYER_BY_ID = Object.fromEntries(LAYERS.map((l) => [l.id, l]));
// 图层 id 是单数，campus.json 里的键是复数
const DATA_KEY = {
  building: 'buildings', road: 'roads', water: 'water',
  ground: 'ground', pitch: 'pitches', label: 'labels',
};

const ROAD_KINDS = ['secondary', 'tertiary', 'residential', 'unclassified', 'service',
  'footway', 'path', 'pedestrian', 'cycleway', 'steps', 'track', 'river'];
const GROUND_KINDS = ['green', 'forest', 'paved', 'parking', 'flowerbed'];
const PITCH_KINDS = ['soccer', 'basketball', 'tennis', 'volleyball', 'badminton', 'pickleball',
  'table_tennis', 'unknown'];
const BUILDING_KINDS = ['university', 'college', 'dormitory', 'school', 'retail', 'apartments',
  'village', 'yes', 'library', 'sports_hall', 'canteen', 'hospital', 'office'];

const DEFAULT_SIZE = { building: [24, 16], water: [40, 30], ground: [30, 20], pitch: [40, 24] };

// 立面预设（从 data/facades.json 读，失败就用这两个默认）
let FACADE_PRESETS = [
  { id: 'facadeA', label: '公共教学楼' },
  { id: 'facadeB', label: '宿舍' },
];

/* ============================================================ 状态 */
const state = {
  data: null,
  tool: 'select',
  drawLayer: 'building',
  visibility: Object.fromEntries(LAYERS.map((l) => [l.id, true])),
  selection: null,          // { layer, index }
  drag: null,
  draw: null,               // { layer, points }
  cam: { x: 0, z: 0, scale: 0.55 },
  history: [],
  future: [],
  dirty: false,
};

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const coordsEl = document.getElementById('coords');
const hintEl = document.getElementById('hint');
const statusEl = document.getElementById('status');
const propsEl = document.getElementById('props');
const listEl = document.getElementById('list');
const filterEl = document.getElementById('filter');

let W = 0, H = 0, DPR = 1;

/* ============================================================ 数据访问 */
function arrOf(layerId) {
  if (!state.data) return null;
  if (layerId === 'boundary') return [state.data.meta.campus];
  return state.data[DATA_KEY[layerId]] || null;
}

function getObj(layerId, index) {
  const a = arrOf(layerId);
  return a ? a[index] || null : null;
}

function objName(layerId, obj, index) {
  if (layerId === 'label') return obj.n || `标注 ${index + 1}`;
  if (layerId === 'road') return `${obj.k || 'road'} · w${obj.w ?? 4}`;
  if (layerId === 'boundary') return '校园边界';
  return obj.n || `${LAYER_BY_ID[layerId].name} ${index + 1}`;
}

/* ============================================================ 相机 / 坐标 */
function worldToScreen(x, z) {
  return [(x - state.cam.x) * state.cam.scale + W / 2, (z - state.cam.z) * state.cam.scale + H / 2];
}
function screenToWorld(px, py) {
  return [(px - W / 2) / state.cam.scale + state.cam.x, (py - H / 2) / state.cam.scale + state.cam.z];
}

function fitAll(useCampus = true) {
  // 默认只框校区边界（OSM 的数据一直铺到校外好几公里，全图缩放会让校区变成一个小点）
  let pts = [];
  const boundary = state.data.meta.campus;
  if (useCampus && Array.isArray(boundary) && boundary.length > 2) {
    pts = boundary;
  } else {
    for (const l of LAYERS) {
      const a = l.id === 'boundary' ? [state.data.meta.campus] : state.data[DATA_KEY[l.id]];
      if (!Array.isArray(a)) continue;
      for (const o of a) {
        if (Array.isArray(o.p)) for (const p of o.p) pts.push(p);
        else if (isFinite(o.x)) pts.push([o.x, o.z]);
      }
    }
  }
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!isFinite(minX)) return;
  state.cam.x = (minX + maxX) / 2;
  state.cam.z = (minZ + maxZ) / 2;
  const spanX = Math.max(1, maxX - minX), spanZ = Math.max(1, maxZ - minZ);
  state.cam.scale = Math.min(W / spanX, H / spanZ) * 0.92;
  requestRender();
}

function centerOn(x, z, scale) {
  state.cam.x = x; state.cam.z = z;
  if (scale) state.cam.scale = scale;
  requestRender();
}

/* ============================================================ 渲染 */
let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; draw(); });
}

function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  const r = cv.getBoundingClientRect();
  W = r.width; H = r.height;
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  requestRender();
}

function polyPath(pts, close = true) {
  ctx.beginPath();
  polyPathAppend(pts, close);
}

/** 只往当前路径里追加一环，不重置。水面要挖洞时必须用这个 */
function polyPathAppend(pts, close = true) {
  for (let i = 0; i < pts.length; i++) {
    const [sx, sy] = worldToScreen(pts[i][0], pts[i][1]);
    if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
  }
  if (close) ctx.closePath();
}

/** 校内地表底色：游戏里有地形草地，编辑器里没有多边形的地方就是黑的，看着像"草坪没显示" */
function drawTerrainBase() {
  const campus = state.data && state.data.meta && state.data.meta.campus;
  if (!Array.isArray(campus) || campus.length < 3) return;
  polyPath(campus, true);
  ctx.fillStyle = '#2c3a26';
  ctx.fill();
}

function drawGrid() {
  const scale = state.cam.scale;
  let step = 100;
  if (scale > 2) step = 10;
  else if (scale > 0.8) step = 25;
  else if (scale > 0.3) step = 100;
  else if (scale > 0.12) step = 250;
  else step = 500;

  const [x0, z0] = screenToWorld(0, 0);
  const [x1, z1] = screenToWorld(W, H);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#1b2029';
  ctx.beginPath();
  for (let x = Math.floor(x0 / step) * step; x < x1; x += step) {
    const [sx] = worldToScreen(x, 0);
    ctx.moveTo(sx, 0); ctx.lineTo(sx, H);
  }
  for (let z = Math.floor(z0 / step) * step; z < z1; z += step) {
    const [, sy] = worldToScreen(0, z);
    ctx.moveTo(0, sy); ctx.lineTo(W, sy);
  }
  ctx.stroke();

  // 原点十字
  const [ox, oy] = worldToScreen(0, 0);
  ctx.strokeStyle = '#2c3644';
  ctx.beginPath();
  ctx.moveTo(ox - 12, oy); ctx.lineTo(ox + 12, oy);
  ctx.moveTo(ox, oy - 12); ctx.lineTo(ox, oy + 12);
  ctx.stroke();
}

function isSelected(layerId, index) {
  const s = state.selection;
  return !!s && s.layer === layerId && s.index === index;
}

function drawLayer(layer) {
  const a = arrOf(layer.id);
  if (!a || !state.visibility[layer.id]) return;
  const scale = state.cam.scale;

  for (let i = 0; i < a.length; i++) {
    const o = a[i];
    const sel = isSelected(layer.id, i);

    if (layer.id === 'label') {
      const [sx, sy] = worldToScreen(o.x, o.z);
      if (sx < -60 || sx > W + 60 || sy < -30 || sy > H + 30) continue;
      ctx.beginPath();
      ctx.arc(sx, sy, sel ? 6 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = sel ? '#ffd479' : layer.color;
      ctx.fill();
      if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); }
      if (o.n && (scale > 0.18 || sel)) {
        ctx.fillStyle = sel ? '#ffe9b0' : '#c9b48a';
        ctx.font = '11px system-ui, sans-serif';
        ctx.fillText(o.n, sx + 7, sy - 6);
      }
      continue;
    }

    if (layer.id === 'road') {
      const pts = o.p;
      if (!pts || pts.length < 2) continue;
      const wpx = Math.max(1.2, (o.w || 4) * scale);
      ctx.beginPath();
      for (let k = 0; k < pts.length; k++) {
        const [sx, sy] = worldToScreen(pts[k][0], pts[k][1]);
        if (k) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = wpx;
      ctx.strokeStyle = sel ? '#ffd479' : (o.k === 'river' ? '#2f5b74' : layer.color);
      ctx.globalAlpha = sel ? 1 : 0.85;
      ctx.stroke();
      ctx.globalAlpha = 1;
      continue;
    }

    // 多边形（水面可能带"洞"= 湖心岛，要挖掉，不然岛被水盖住）
    const pts = o.p;
    if (!pts || pts.length < 2) continue;
    polyPath(pts, true);
    const holes = layer.id === 'water' && Array.isArray(o.holes) && o.holes.length ? o.holes : null;
    if (holes) for (const h of holes) polyPathAppend(h, true);
    ctx.lineWidth = sel ? 2 : 1;
    if (layer.id === 'boundary') {
      ctx.strokeStyle = sel ? '#ffd479' : layer.color;
      ctx.setLineDash([6, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = layer.color;
      ctx.globalAlpha = layer.id === 'building' ? 0.92 : 0.55;
      ctx.fill(holes ? 'evenodd' : 'nonzero');
      ctx.globalAlpha = 1;
      if (holes) {
        // 岛的轮廓单独描一下，方便看出这是个可以被编辑的环
        for (const h of holes) {
          polyPath(h, true);
          ctx.strokeStyle = 'rgba(126,208,138,0.8)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      ctx.strokeStyle = sel ? '#ffd479' : 'rgba(0,0,0,.45)';
      ctx.stroke();
      if (layer.id === 'water' && o.deck) {
        // 桥面示意
        ctx.beginPath();
        for (let k = 0; k < o.deck.length; k++) {
          const [sx, sy] = worldToScreen(o.deck[k][0], o.deck[k][1]);
          if (k) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        }
        ctx.strokeStyle = '#b98f5f';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }
  }
}

/** 一个对象的所有顶点环：普通多边形只有外环，水面还可能有洞（湖心岛） */
function ringsOf(o) {
  if (!o) return [];
  const out = [];
  if (Array.isArray(o.p)) out.push(o.p);
  if (Array.isArray(o.holes)) for (const h of o.holes) out.push(h);
  return out;
}

function drawHandles() {
  const s = state.selection;
  if (!s) return;
  if (state.tool !== 'select') return;
  const o = getObj(s.layer, s.index);
  if (!o) return;

  const drawPt = (x, z, color) => {
    const [sx, sy] = worldToScreen(x, z);
    ctx.beginPath();
    ctx.rect(sx - 4, sy - 4, 8, 8);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#0b0e12';
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  if (Array.isArray(o.p)) {
    const rings = ringsOf(o);
    rings.forEach((ring, ri) => {
      const color = ri === 0 ? '#4cc2ff' : '#7ed08a';   // 外环蓝、洞（岛）绿
      for (const p of ring) drawPt(p[0], p[1], color);
    });
  } else if (isFinite(o.x)) {
    drawPt(o.x, o.z, '#4cc2ff');
  }
}

function drawDraft() {
  const d = state.draw;
  if (!d || !d.points.length) return;
  const layer = LAYER_BY_ID[d.layer];
  ctx.beginPath();
  for (let i = 0; i < d.points.length; i++) {
    const [sx, sy] = worldToScreen(d.points[i][0], d.points[i][1]);
    if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
  }
  if (d.cursor) {
    const [sx, sy] = worldToScreen(d.cursor[0], d.cursor[1]);
    ctx.lineTo(sx, sy);
  }
  ctx.strokeStyle = '#4cc2ff';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const p of d.points) {
    const [sx, sy] = worldToScreen(p[0], p[1]);
    ctx.beginPath();
    ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#4cc2ff';
    ctx.fill();
  }
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0e1116';
  ctx.fillRect(0, 0, W, H);
  drawGrid();
  drawTerrainBase();
  for (const layer of LAYERS) drawLayer(layer);
  drawHandles();
  drawDraft();
}

/* ============================================================ 命中测试 */
/** 返回该点下的所有对象，按绘制顺序从上到下排（水面会盖住下面的草地，所以都可能被选中） */
function hitTestAll(px, py) {
  const [wx, wz] = screenToWorld(px, py);
  const tol = 6 / state.cam.scale;
  const out = [];

  for (let li = LAYERS.length - 1; li >= 0; li--) {
    const layer = LAYERS[li];
    if (!state.visibility[layer.id]) continue;
    const a = arrOf(layer.id);
    if (!a) continue;

    for (let i = a.length - 1; i >= 0; i--) {
      const o = a[i];
      if (layer.id === 'label') {
        const dx = (o.x - wx) * state.cam.scale, dz = (o.z - wz) * state.cam.scale;
        if (Math.hypot(dx, dz) < 10) out.push({ layer: layer.id, index: i });
        continue;
      }
      if (layer.id === 'road') {
        const pts = o.p || [];
        const half = (o.w || 4) / 2 + tol;
        for (let k = 1; k < pts.length; k++) {
          if (distToSeg(wx, wz, pts[k - 1], pts[k]) < half) { out.push({ layer: layer.id, index: i }); break; }
        }
        continue;
      }
      if (Array.isArray(o.p) && o.p.length >= 3 && pointInPoly(wx, wz, o.p)) {
        out.push({ layer: layer.id, index: i });
      }
    }
  }
  return out;
}

function hitTest(px, py) {
  const all = hitTestAll(px, py);
  return all.length ? all[0] : null;
}

function distToSeg(px, pz, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 ? ((px - a[0]) * dx + (pz - a[1]) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz));
}

/** 命中某个顶点（编辑时拖点用） */
function hitVertex(px, py) {
  const s = state.selection;
  if (!s) return null;
  const o = getObj(s.layer, s.index);
  if (!o) return null;
  const [wx, wz] = screenToWorld(px, py);
  const r = 7 / state.cam.scale;
  if (Array.isArray(o.p)) {
    const rings = ringsOf(o);
    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri];
      for (let i = 0; i < ring.length; i++) {
        if (Math.hypot(ring[i][0] - wx, ring[i][1] - wz) < r) return { ring: ri, index: i };
      }
    }
  } else if (isFinite(o.x) && Math.hypot(o.x - wx, o.z - wz) < r) return { ring: -1, index: 0 };
  return null;
}

/* ============================================================ 历史 */
function snapshot() {
  return JSON.stringify(state.data);
}

function pushHistory() {
  state.history.push(snapshot());
  if (state.history.length > 40) state.history.shift();
  state.future.length = 0;
  updateUndoButtons();
}

function undo() {
  if (!state.history.length) return;
  state.future.push(snapshot());
  state.data = JSON.parse(state.history.pop());
  state.selection = null;
  state.dirty = true;
  refreshAll();
  updateUndoButtons();
}

function redo() {
  if (!state.future.length) return;
  state.history.push(snapshot());
  state.data = JSON.parse(state.future.pop());
  state.selection = null;
  state.dirty = true;
  refreshAll();
  updateUndoButtons();
}

function updateUndoButtons() {
  document.getElementById('btnUndo').disabled = !state.history.length;
  document.getElementById('btnRedo').disabled = !state.future.length;
}

/* ============================================================ 属性面板 */
function field(label, html) {
  const d = document.createElement('div');
  d.className = 'field';
  d.innerHTML = `<label>${label}</label>${html}`;
  return d;
}

function renderProps() {
  const s = state.selection;
  const o = s ? getObj(s.layer, s.index) : null;
  if (!o) {
    propsEl.innerHTML = '<div class="empty">选中一个对象来编辑属性</div>';
    return;
  }
  propsEl.innerHTML = '';
  const layer = LAYER_BY_ID[s.layer];

  const head = document.createElement('div');
  head.className = 'field';
  head.innerHTML = `<label>${layer.name} · 第 ${s.index + 1} 个</label>`;
  propsEl.appendChild(head);

  const bind = (key, label, type = 'text', options = null) => {
    let input;
    if (options) {
      input = `<select data-k="${key}">${options.map((v) =>
        `<option value="${v}"${o[key] === v ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
    } else {
      input = `<input data-k="${key}" type="${type}" value="${o[key] ?? ''}" />`;
    }
    const f = field(label, input);
    propsEl.appendChild(f);
    const el = f.querySelector('[data-k]');
    if (!el) return null;
    el.addEventListener('change', () => {
      pushHistory();
      const v = el.value;
      o[key] = type === 'number' ? Number(v) : v;
      state.dirty = true;
      requestRender();
      refreshList();
      setStatus('已修改，别忘了保存', '');
    });
    return el;
  };

  if (s.layer === 'building') {
    bind('n', '名称');
    bind('k', '类型', 'text', BUILDING_KINDS);
    bind('h', '高度 (m)', 'number');
    bind('f', '层数', 'number');

    // 单独指定立面：留空 = 按类型自动（宿舍用 facadeB，其余 facadeA）
    const ids = ['', ...FACADE_PRESETS.map((p2) => p2.id)];
    const labelOf = (id) => (id === '' ? '自动（按类型）'
      : (FACADE_PRESETS.find((p2) => p2.id === id)?.label || id));
    const f = field('立面样式', `<select data-k="tex">${ids.map((id) =>
      `<option value="${id}"${(o.tex || '') === id ? ' selected' : ''}>${labelOf(id)}</option>`).join('')}</select>`);
    propsEl.appendChild(f);
    const sel = f.querySelector('[data-k]');
    sel.addEventListener('change', () => {
      pushHistory();
      if (sel.value) o.tex = sel.value; else delete o.tex;
      state.dirty = true;
      setStatus('立面已设为 ' + labelOf(sel.value) + '，保存后游戏生效', '');
    });
  } else if (s.layer === 'road') {
    bind('k', '道路类型', 'text', ROAD_KINDS);
    bind('w', '宽度 (m)', 'number');
  } else if (s.layer === 'water') {
    bind('name', '名称');
  } else if (s.layer === 'ground') {
    bind('k', '地块类型', 'text', GROUND_KINDS);
    bind('name', '名称');
  } else if (s.layer === 'pitch') {
    bind('s', '球场类型', 'text', PITCH_KINDS);
  } else if (s.layer === 'label') {
    bind('n', '文字');
    bind('k', '类型');
    bind('h', '字号', 'number');
  }

  // 坐标摘要
  if (Array.isArray(o.p)) {
    const f = field('控制点', `<div style="color:#8b98ab;font-size:11.5px">${o.p.length} 个顶点 · 拖动蓝色方块可改</div>`);
    propsEl.appendChild(f);
  }

  // 操作
  const ops = document.createElement('div');
  ops.className = 'btnrow';
  ops.style.marginTop = '6px';
  if (!layer.fixed) {
    const dup = document.createElement('button');
    dup.className = 'ghost';
    dup.textContent = '复制一份';
    dup.onclick = () => duplicateSelected();
    ops.appendChild(dup);
  }
  if (!layer.fixed) {
    const del = document.createElement('button');
    del.className = 'ghost';
    del.style.color = '#ff8f8f';
    del.textContent = '删除';
    del.onclick = () => deleteSelected();
    ops.appendChild(del);
  }
  propsEl.appendChild(ops);
}

/* ============================================================ 对象列表 */
function refreshList() {
  if (!state.data) return;
  const q = filterEl.value.trim().toLowerCase();
  listEl.innerHTML = '';
  const frag = document.createDocumentFragment();
  let shown = 0;

  for (const layer of LAYERS) {
    const a = arrOf(layer.id);
    if (!a) continue;
    const items = [];
    for (let i = 0; i < a.length; i++) {
      const nm = objName(layer.id, a[i], i);
      if (q && !nm.toLowerCase().includes(q)) continue;
      items.push([i, nm]);
    }
    if (!items.length) continue;

    const head = document.createElement('div');
    head.style.cssText = 'padding:6px 8px 3px;font-size:11px;color:#66738a;letter-spacing:.5px';
    head.textContent = `${layer.name} · ${items.length}`;
    frag.appendChild(head);

    for (const [i, nm] of items.slice(0, 400)) {
      const el = document.createElement('div');
      el.className = 'item';
      if (isSelected(layer.id, i)) el.classList.add('sel');
      el.textContent = nm;
      el.onclick = () => {
        state.selection = { layer: layer.id, index: i };
        const o = getObj(layer.id, i);
        if (o) {
          if (Array.isArray(o.p) && o.p.length) {
            const cx = o.p.reduce((t, p) => t + p[0], 0) / o.p.length;
            const cz = o.p.reduce((t, p) => t + p[1], 0) / o.p.length;
            if (state.cam.scale < 1.2) centerOn(cx, cz, 2.2);
          } else if (isFinite(o.x)) {
            if (state.cam.scale < 1.2) centerOn(o.x, o.z, 2.2);
          }
        }
        refreshAll();
      };
      frag.appendChild(el);
      shown++;
    }
  }
  listEl.appendChild(frag);
  if (!shown) {
    listEl.innerHTML = '<div class="item" style="cursor:default">没有匹配的对象</div>';
  }
}

/* ============================================================ 编辑操作 */
function newId() { return Date.now() + Math.random(); }

function deleteSelected() {
  const s = state.selection;
  if (!s || LAYER_BY_ID[s.layer].fixed) return;
  pushHistory();
  arrOf(s.layer).splice(s.index, 1);
  state.selection = null;
  state.dirty = true;
  refreshAll();
  setStatus('已删除', '');
}

function duplicateSelected() {
  const s = state.selection;
  if (!s || LAYER_BY_ID[s.layer].fixed) return;
  const src = getObj(s.layer, s.index);
  if (!src) return;
  pushHistory();
  const copy = JSON.parse(JSON.stringify(src));
  copy.__dup = newId();
  if (Array.isArray(copy.p)) {
    copy.p = copy.p.map(([x, z]) => [x + 8, z + 8]);
    if (copy.deck) copy.deck = copy.deck.map(([x, z]) => [x + 8, z + 8]);
  } else if (isFinite(copy.x)) {
    copy.x += 8; copy.z += 8;
  }
  delete copy.__dup;
  const a = arrOf(s.layer);
  a.push(copy);
  state.selection = { layer: s.layer, index: a.length - 1 };
  state.dirty = true;
  refreshAll();
  setStatus('已复制', '');
}

function finishDraw() {
  const d = state.draw;
  state.draw = null;
  if (!d || d.points.length < 2) { requestRender(); return; }

  pushHistory();
  const layer = d.layer;

  if (layer === 'road') {
    state.data.roads.push({ p: d.points, k: 'residential', w: 8 });
    state.selection = { layer: 'road', index: state.data.roads.length - 1 };
  } else if (layer === 'label') {
    state.data.labels.push({ x: d.points[0][0], z: d.points[0][1], n: '新标注', k: 'yes', h: 6 });
    state.selection = { layer: 'label', index: state.data.labels.length - 1 };
  } else {
    const a = state.data[DATA_KEY[layer]];
    const obj = { p: d.points };
    if (layer === 'building') { obj.n = '新建筑'; obj.k = 'yes'; obj.h = 12; obj.f = 3; }
    if (layer === 'water') { obj.k = 'water'; }
    if (layer === 'ground') { obj.k = 'green'; }
    if (layer === 'pitch') { obj.s = 'basketball'; }
    a.push(obj);
    state.selection = { layer, index: a.length - 1 };
  }
  state.dirty = true;
  refreshAll();
  setStatus('已新建，可在右侧改属性', '');
}

/* ============================================================ 交互 */
let spaceDown = false;
let mouse = { x: 0, y: 0, down: false, button: 0 };

cv.addEventListener('mousedown', (e) => {
  cv.focus();
  mouse.down = true;
  mouse.button = e.button;
  const rect = cv.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;

  // 中键 / 空格 / 右键 = 平移
  if (e.button === 1 || e.button === 2 || spaceDown) {
    state.drag = { mode: 'pan', sx: px, sy: py, cx: state.cam.x, cz: state.cam.z };
    cv.classList.add('panning');
    e.preventDefault();
    return;
  }

  if (state.tool === 'select') {
    // 先看是不是拖顶点
    const vi = hitVertex(px, py);
    if (vi !== null) {
      pushHistory();
      state.drag = { mode: 'vertex', ring: vi.ring, index: vi.index };
      return;
    }
    // 同一个位置可能叠着好几个对象（比如水面盖住草地），
    // 连点就在它们之间循环，否则下面那层永远选不到
    const all = hitTestAll(px, py);
    const last = state.lastClick;
    const sameSpot = last && Math.hypot(px - last.x, py - last.y) < 6;
    state.lastClick = { x: px, y: py };

    let hit = all[0] || null;
    if (all.length > 1) {
      let idx = -1;
      if (sameSpot) {
        idx = all.findIndex((c) => state.selection
          && c.layer === state.selection.layer && c.index === state.selection.index);
      }
      if (idx >= 0) hit = all[(idx + 1) % all.length];
      if (all.length > 1 && idx >= 0) {
        setStatus(`此处有 ${all.length} 个对象叠加，再点一次切换到下一个`, '');
      }
    }

    if (hit) {
      state.selection = hit;
      const o = getObj(hit.layer, hit.index);
      pushHistory();
      state.drag = { mode: 'move', start: screenToWorld(px, py), obj: o,
        p0: Array.isArray(o.p) ? o.p.map((q) => [...q]) : null,
        x0: o.x, z0: o.z };
      refreshAll();
    } else {
      state.selection = null;
      state.drag = { mode: 'pan', sx: px, sy: py, cx: state.cam.x, cz: state.cam.z };
      refreshAll();
    }
    return;
  }

  // 绘制模式
  const [wx, wz] = screenToWorld(px, py);
  if (!state.draw) state.draw = { layer: state.tool === 'road' ? 'road' : (state.tool === 'label' ? 'label' : state.drawLayer), points: [] };
  if (state.tool === 'label') {
    state.draw.points = [[wx, wz]];
    finishDraw();
    return;
  }
  state.draw.points.push([wx, wz]);
  requestRender();
});

cv.addEventListener('mousemove', (e) => {
  const rect = cv.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  const [wx, wz] = screenToWorld(px, py);
  coordsEl.textContent = `x ${wx.toFixed(1)}　z ${wz.toFixed(1)}　缩放 ${state.cam.scale.toFixed(2)}`;

  if (state.draw) { state.draw.cursor = [wx, wz]; requestRender(); }

  const d = state.drag;
  if (!d) return;

  if (d.mode === 'pan') {
    state.cam.x = d.cx - (px - d.sx) / state.cam.scale;
    state.cam.z = d.cz - (py - d.sy) / state.cam.scale;
    requestRender();
  } else if (d.mode === 'vertex') {
    const o = getObj(state.selection.layer, state.selection.index);
    if (!o) return;
    const rings = ringsOf(o);
    if (d.ring >= 0 && rings[d.ring]) {
      rings[d.ring][d.index][0] = wx;
      rings[d.ring][d.index][1] = wz;
    } else if (isFinite(o.x)) { o.x = wx; o.z = wz; }
    state.dirty = true;
    requestRender();
  } else if (d.mode === 'move') {
    const dx = wx - d.start[0], dz = wz - d.start[1];
    if (d.p0) d.obj.p = d.p0.map(([x, z]) => [x + dx, z + dz]);
    else { d.obj.x = d.x0 + dx; d.obj.z = d.z0 + dz; }
    state.dirty = true;
    requestRender();
  }
});

window.addEventListener('mouseup', () => {
  if (state.drag) {
    const moved = state.drag.mode !== 'pan';
    state.drag = null;
    cv.classList.remove('panning');
    if (moved) { refreshList(); }
  }
  mouse.down = false;
});

cv.addEventListener('contextmenu', (e) => e.preventDefault());

cv.addEventListener('dblclick', () => {
  if (state.draw) finishDraw();
});

cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = cv.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  const [wx, wz] = screenToWorld(px, py);
  const factor = Math.exp(-e.deltaY * 0.0015);
  state.cam.scale = Math.max(0.02, Math.min(30, state.cam.scale * factor));
  // 保持光标下的世界点不动
  const [nx, nz] = screenToWorld(px, py);
  state.cam.x += wx - nx;
  state.cam.z += wz - nz;
  requestRender();
}, { passive: false });

/* ============================================================ 键盘 */
window.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);

  if (e.code === 'Space' && !typing) { spaceDown = true; return; }

  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyZ') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
    e.preventDefault();
    saveToDisk();
    return;
  }
  if (typing) return;

  if (e.code === 'Escape') {
    if (state.draw) { state.draw = null; requestRender(); }
    else { state.selection = null; refreshAll(); }
    return;
  }
  if (e.code === 'Enter' && state.draw) { finishDraw(); return; }
  if (e.code === 'Delete' || e.code === 'Backspace') { deleteSelected(); return; }

  const map = { KeyV: 'select', KeyR: 'road', KeyP: 'poly', KeyL: 'label' };
  if (map[e.code]) { setTool(map[e.code]); return; }
  if (e.code === 'KeyF') { fitAll(); return; }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') spaceDown = false;
});

/* ============================================================ 工具 / UI */
function setTool(tool) {
  state.tool = tool;
  state.draw = null;
  for (const b of document.querySelectorAll('.tb[data-tool]')) {
    b.classList.toggle('on', b.dataset.tool === tool);
  }
  drawLayerSelect.style.display = tool === 'poly' ? '' : 'none';
  setHint();
  requestRender();
}

function setHint() {
  const t = state.tool;
  if (t === 'select') {
    hintEl.textContent = '拖动蓝色方块改顶点 · 拖动物体整体移动 · 空白处拖拽平移 · 滚轮缩放';
  } else if (t === 'road') {
    hintEl.textContent = '点击加点画路 · 双击或回车结束 · Esc 取消';
  } else if (t === 'poly') {
    hintEl.textContent = `点击加点画「${LAYER_BY_ID[state.drawLayer].name}」· 双击或回车闭合 · Esc 取消`;
  } else if (t === 'label') {
    hintEl.textContent = '点一下放一个标注';
  }
}

function setStatus(msg, cls) {
  statusEl.textContent = msg;
  statusEl.className = cls || '';
}

function refreshAll() {
  renderProps();
  refreshList();
  requestRender();
  // 每次编辑（拖动顶点、改属性、增删对象）都把新数据推给 3D 预览
  schedulePreview();
}

// 节流推送：连续拖动时合并成一次
let _pvTimer = null;
function schedulePreview() {
  if (typeof pushPreview !== 'function') return;
  clearTimeout(_pvTimer);
  _pvTimer = setTimeout(() => pushPreview(false), 320);
}

/* 画多边形的目标图层下拉 */
const drawLayerSelect = document.createElement('select');
drawLayerSelect.className = 'tb';
drawLayerSelect.style.cssText = 'background:#222834;color:#dfe6f0;border:1px solid #2e3644';
for (const id of ['building', 'water', 'ground', 'pitch']) {
  const o = document.createElement('option');
  o.value = id; o.textContent = LAYER_BY_ID[id].name;
  drawLayerSelect.appendChild(o);
}
drawLayerSelect.onchange = () => { state.drawLayer = drawLayerSelect.value; setHint(); };
drawLayerSelect.style.display = 'none';
document.getElementById('toolbar').appendChild(drawLayerSelect);

/* 图层面板 */
const layersEl = document.getElementById('layers');
for (const layer of LAYERS) {
  const row = document.createElement('label');
  row.className = 'layer';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = true;
  cb.onchange = () => { state.visibility[layer.id] = cb.checked; requestRender(); };
  const sw = document.createElement('span');
  sw.className = 'sw';
  sw.style.background = layer.color;
  const nm = document.createElement('span');
  nm.textContent = layer.name;
  const cnt = document.createElement('span');
  cnt.className = 'cnt';
  cnt.dataset.layer = layer.id;
  row.append(cb, sw, nm, cnt);
  layersEl.appendChild(row);
}

function updateCounts() {
  for (const layer of LAYERS) {
    const el = layersEl.querySelector(`.cnt[data-layer="${layer.id}"]`);
    const a = arrOf(layer.id);
    if (el) el.textContent = a ? a.length : '—';
  }
}

/* 工具栏按钮 */
for (const b of document.querySelectorAll('.tb[data-tool]')) {
  b.onclick = () => setTool(b.dataset.tool);
}
document.getElementById('btnUndo').onclick = undo;
document.getElementById('btnRedo').onclick = redo;
document.getElementById('btnFit').onclick = fitAll;
filterEl.oninput = refreshList;

/* ============================================================ 读 / 存 */
async function loadFacadePresets() {
  try {
    const j = await (await fetch('./data/facades.json?v=' + Date.now())).json();
    const list = Array.isArray(j.presets) ? j.presets.filter((x) => x && x.id) : [];
    if (list.length) FACADE_PRESETS = list;
  } catch (e) { /* 用内置默认 */ }
}

async function loadData() {
  setStatus('正在加载 campus.json…', '');
  const res = await fetch('/api/campus?v=' + Date.now());
  if (!res.ok) throw new Error('HTTP ' + res.status);
  state.data = await res.json();
  state.history.length = 0;
  state.future.length = 0;
  updateUndoButtons();
  updateCounts();
  refreshAll();
  fitAll();
  setStatus('已加载，可以开始编辑', 'ok');
}

async function saveToDisk() {
  if (!state.data) return;
  setStatus('正在保存…', '');
  try {
    const res = await fetch('/api/campus', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(state.data),
    });
    const j = await res.json();
    if (!j.ok) {
      setStatus('保存失败：' + (j.error || '') + ' ' + (j.details ? j.details.join('；') : ''), 'err');
      return;
    }
    state.dirty = false;
    updateCounts();
    setStatus(`已保存 · 建筑 ${j.counts.buildings} 路 ${j.counts.roads} 水 ${j.counts.water}`
      + (j.backup ? ` · 旧版备份 ${j.backup}` : ''), 'ok');
    pushPreview(true);
  } catch (e) {
    setStatus('保存失败：' + e.message, 'err');
  }
}

document.getElementById('btnSave').onclick = saveToDisk;


/* ============================================================ 3D 实时预览 */
const previewFrame = document.getElementById('previewFrame');
const previewWrap = document.getElementById('previewWrap');
const previewStatus = document.getElementById('previewStatus');
const btnLive = document.getElementById('btnLive');
let liveOn = true;
let previewReady = false;
let previewTimer = null;

function setPreviewStatus(text, cls = '') {
  if (!previewStatus) return;
  previewStatus.textContent = text;
  previewStatus.style.color = cls === 'err' ? '#ff6b6b' : (cls === 'ok' ? '#7ed08a' : '');
}

// 预览页通过 postMessage 回传重建结果
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || typeof m !== 'object') return;
  if (m.type === 'guet:pong') {
    previewReady = true;
    setPreviewStatus('已连接 · 改动会实时推送', 'ok');
  } else if (m.type === 'guet:rebuilt') {
    const r = m.result || {};
    if (r.ok) setPreviewStatus(`已重建 ${r.ms}ms · 建筑 ${r.buildings}`, 'ok');
    else setPreviewStatus('重建失败：' + (r.error || ''), 'err');
  }
});

function pingPreview() {
  try { previewFrame.contentWindow.postMessage({ type: 'guet:ping' }, '*'); } catch (e) { /* 还没加载好 */ }
}

function pushPreview(immediate = false) {
  if (!liveOn || !state.data) return;
  const send = () => {
    try {
      previewFrame.contentWindow.postMessage({
        type: 'guet:setData',
        data: state.data,
        view: { x: state.cam.x, z: state.cam.z, scale: state.cam.scale },
      }, '*');
      setPreviewStatus('推送中…');
    } catch (e) {
      setPreviewStatus('预览未就绪：' + e.message, 'err');
    }
  };
  // 连续拖动时合并成一次，避免每帧都重建
  clearTimeout(previewTimer);
  if (immediate) send();
  else previewTimer = setTimeout(send, 260);
}

previewFrame.addEventListener('load', () => {
  setPreviewStatus('加载中…');
  const t = setInterval(() => {
    pingPreview();
    if (previewReady) { clearInterval(t); pushPreview(true); }
  }, 600);
  setTimeout(() => clearInterval(t), 20000);
});

btnLive.onclick = () => {
  liveOn = !liveOn;
  btnLive.classList.toggle('on', liveOn);
  setPreviewStatus(liveOn ? '实时预览已开启' : '实时预览已关闭（点「刷新」手动重建）');
  if (liveOn) pushPreview(true);
};

document.getElementById('btnRefreshPreview').onclick = () => pushPreview(true);

document.getElementById('btnOpenTab').onclick = () => {
  window.open('./index.html?shot=1', '_blank');
};

document.getElementById('btnHidePreview').onclick = () => {
  previewWrap.classList.toggle('hidden');
  requestRender();
  resize();
};

/* 分隔条拖动 */
(function initSplitter() {
  const bar = document.getElementById('splitter');
  let dragging = false;
  bar.addEventListener('mousedown', (e) => {
    dragging = true;
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const app = document.getElementById('app');
    const rect = app.getBoundingClientRect();
    const fromRight = rect.right - e.clientX - 290;   // 扣掉右侧属性栏
    const w = Math.max(240, Math.min(rect.width * 0.7, fromRight));
    previewWrap.style.width = w + 'px';
    resize();
    requestRender();
  });
  window.addEventListener('mouseup', () => { dragging = false; });
})();

/* 备份弹窗 */
const modal = document.getElementById('modal');
const modalBody = document.getElementById('modalBody');

document.getElementById('btnBackups').onclick = async () => {
  modal.classList.add('on');
  modalBody.innerHTML = '<div style="padding:12px;color:#8b98ab">加载中…</div>';
  try {
    const j = await (await fetch('/api/backups')).json();
    if (!j.ok) throw new Error(j.error);
    if (!j.backups.length) { modalBody.innerHTML = '<div style="padding:12px;color:#8b98ab">还没有备份</div>'; return; }
    modalBody.innerHTML = '';
    for (const b of j.backups) {
      const row = document.createElement('div');
      row.className = 'bk';
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = b.name.replace('campus-', '').replace('.json', '');
      const s = document.createElement('span');
      s.className = 's';
      s.textContent = (b.size / 1024).toFixed(0) + ' KB';
      row.append(t, s);
      row.onclick = async () => {
        if (!confirm('恢复这个备份？当前内容会先被覆盖。')) return;
        const r = await (await fetch('/api/restore', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: b.name }),
        })).json();
        if (r.ok) { modal.classList.remove('on'); await loadData(); setStatus('已恢复 ' + b.name, 'ok'); }
        else setStatus('恢复失败：' + r.error, 'err');
      };
      modalBody.appendChild(row);
    }
  } catch (e) {
    modalBody.innerHTML = `<div style="padding:12px;color:#ff8f8f">${e.message}</div>`;
  }
};
modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('on'); });

/* 未保存提醒 */
window.addEventListener('beforeunload', (e) => {
  if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
});

/* ============================================================ 启动 */
window.addEventListener('resize', resize);
resize();
loadFacadePresets().then(loadData).catch((e) => setStatus('加载失败：' + e.message, 'err'));
setHint();
window.__editor = { state, fitAll, loadData, saveToDisk, setTool, refreshAll };