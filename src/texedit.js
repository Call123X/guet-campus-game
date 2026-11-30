// 贴图管理：列出 assets/tex/ 里的文件贴图，支持上传替换 + 回滚
// 程序化贴图只做说明，不在这里改（它们由代码在运行时画出来）

/* ------------------------------------------------------------ 用途说明 */
const USAGE = {
  'grass-diff.jpg': { use: '草地 / 地形颜色贴图', where: 'terrain, matGrass' },
  'grass-nor.jpg': { use: '草地法线', where: 'terrain' },
  'asphalt_02-diff.jpg': { use: '沥青路面', where: 'matAsphalt' },
  'asphalt_02-nor.jpg': { use: '沥青法线', where: 'matAsphalt' },
  'concrete_tiles_02-diff.jpg': { use: '人行道 / 铺装砖', where: 'matPaver, 路缘石, 台阶' },
  'concrete_tiles_02-nor.jpg': { use: '铺装法线', where: 'matPaver' },
  'grey_plaster_02-diff.jpg': { use: '教学楼立面底图（合成窗户用）', where: 'facadeA' },
  'concrete_wall_001-diff.jpg': { use: '宿舍立面底图（合成窗户用）', where: 'facadeB' },
  'gravel_floor_02-diff.jpg': { use: '屋顶 / 碎石地面', where: 'matRoof' },
};

const PROCEDURAL = [
  {
    t: '建筑立面（窗户）',
    d: '用上面两张墙面照片当底，代码在 canvas 上画窗框、玻璃反光、楼板线，再生成夜景自发光图。想改窗户大小/间距/颜色，改这里的参数。',
    where: 'src/textures.js · facade(wallTex, opt)',
    params: 'wx0/wx1 窗宽范围 · wy0/wy1 窗高范围 · frame 窗框色 · tint 墙面色调',
  },
  {
    t: '店招图集',
    d: '学生街店铺的名字牌，10 行 × 2 列的图集，左边写店名。',
    where: 'src/world.js · buildSignAtlas()',
    params: '招牌数量、字体、底色都在函数里',
  },
  {
    t: '树叶',
    d: '一团叶子的 canvas 贴图，贴在十字交叉面上当树冠。',
    where: 'src/world.js · 约 1632 行',
    params: '颜色、疏密由噪声和随机数控制',
  },
  {
    t: '木栈道木板',
    d: '思援湖栈道的横向木板纹（含木纹和板缝）。',
    where: 'src/world.js · buildBoardwalks()',
    params: '板宽 0.42m、板色 #b98a55/#a97c48',
  },
  {
    t: '玩家名字牌',
    d: '角色头顶的昵称标签。',
    where: 'src/hud.js · makeNameTag()',
    params: '字号、圆角、底色',
  },
  {
    t: '地标牌子',
    d: '南门等处的校名/景点标牌。',
    where: 'src/landmarks.js · 约 90 行',
    params: '标题文字、边框',
  },
  {
    t: '角色衣服',
    d: '角色贴身的 T 恤/裤子纹理（带细网格防止纯色）。',
    where: 'src/player.js · 约 88 行',
    params: '主色、条纹',
  },
  {
    t: '联机玩家名字',
    d: '联机时别人头顶显示的名字精灵图。',
    where: 'src/net.js · 约 76 行',
    params: '字体、背景色',
  },
  {
    t: '校车车身字',
    d: '穿梭巴士侧面的校名文字。',
    where: 'src/shuttle.js · canvasTex()',
    params: '文字、字体',
  },
];

/* ------------------------------------------------------------ DOM */
const grid = document.getElementById('grid');
const proc = document.getElementById('proc');
const statusEl = document.getElementById('status');
const filePick = document.getElementById('filePick');
const bkPanel = document.getElementById('bkPanel');

let pending = null;   // 正在替换的文件名

function setStatus(msg, cls) {
  statusEl.textContent = msg;
  statusEl.className = 'on ' + (cls || '');
  clearTimeout(setStatus._t);
  setStatus._t = setTimeout(() => { statusEl.className = ''; }, 3200);
}

function kb(n) {
  return n > 1024 * 1024 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB';
}

/* ------------------------------------------------------------ 渲染 */
function renderFiles(files) {
  grid.innerHTML = '';
  if (!files.length) {
    grid.innerHTML = '<div style="color:#8b98ab">assets/tex/ 里没有图片</div>';
    return;
  }
  for (const f of files) {
    const info = USAGE[f.name] || {};
    const card = document.createElement('div');
    card.className = 'card';

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    const img = document.createElement('img');
    img.src = './assets/tex/' + encodeURIComponent(f.name) + '?v=' + Math.round(f.mtime);
    img.alt = f.name;
    thumb.appendChild(img);
    if (f.name.includes('-nor')) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = '法线';
      thumb.appendChild(tag);
    }

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `
      <div class="nm">${f.name}</div>
      <div class="use">${info.use || '（未登记用途）'}</div>
      <div class="sz">${kb(f.size)} · ${info.where || '—'}</div>`;

    const actions = document.createElement('div');
    actions.className = 'actions';
    const btn = document.createElement('button');
    btn.className = 'primary';
    btn.textContent = '替换';
    btn.onclick = () => { pending = f.name; filePick.value = ''; filePick.click(); };
    actions.appendChild(btn);

    card.append(thumb, meta, actions);
    grid.appendChild(card);
  }
}

function renderProcedural() {
  proc.innerHTML = '';
  for (const p of PROCEDURAL) {
    const d = document.createElement('div');
    d.className = 'proc';
    d.innerHTML = `
      <div class="t">${p.t}</div>
      <div class="d">${p.d}</div>
      <div class="d" style="margin-top:6px"><code>${p.where}</code></div>
      ${p.params ? `<div class="d" style="margin-top:4px;color:#66738a">${p.params}</div>` : ''}`;
    proc.appendChild(d);
  }
}

/* ------------------------------------------------------------ 数据 */
async function loadFiles() {
  const j = await (await fetch('/api/textures')).json();
  if (!j.ok) throw new Error(j.error || '读取失败');
  renderFiles(j.files);
  return j.files;
}

async function loadBackups() {
  try {
    const j = await (await fetch('/api/texture-backups')).json();
    if (!j.ok) throw new Error(j.error);
    if (!j.backups.length) {
      bkPanel.innerHTML = '<div style="color:#8b98ab;font-size:12px">还没有备份</div>';
      return;
    }
    bkPanel.innerHTML = '';
    for (const b of j.backups.slice(0, 30)) {
      const row = document.createElement('div');
      row.className = 'bk';
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = b.name + '  ·  ' + kb(b.size);
      const btn = document.createElement('button');
      btn.textContent = '恢复';
      btn.onclick = async () => {
        if (!confirm('恢复这张旧贴图？当前文件会被覆盖。')) return;
        const r = await (await fetch('/api/texture-restore', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: b.name }),
        })).json();
        if (r.ok) { setStatus('已恢复 ' + b.name, 'ok'); await loadFiles(); await loadBackups(); }
        else setStatus('恢复失败：' + r.error, 'err');
      };
      row.append(n, btn);
      bkPanel.appendChild(row);
    }
  } catch (e) {
    bkPanel.innerHTML = `<div style="color:#ff8f8f;font-size:12px">${e.message}</div>`;
  }
}

/* ------------------------------------------------------------ 上传 */
filePick.onchange = async () => {
  const file = filePick.files && filePick.files[0];
  if (!file || !pending) return;
  const name = pending;
  pending = null;
  setStatus('正在上传 ' + name + '…');
  try {
    const res = await fetch('/api/texture?name=' + encodeURIComponent(name), {
      method: 'POST',
      body: file,
    });
    const j = await res.json();
    if (!j.ok) { setStatus('上传失败：' + (j.error || res.status), 'err'); return; }
    setStatus(`已替换 ${name}（${kb(j.size)}）` + (j.backup ? ' · 旧图已备份' : ''), 'ok');
    await loadFiles();
    await loadBackups();
  } catch (e) {
    setStatus('上传失败：' + e.message, 'err');
  }
};

/* ------------------------------------------------------------ 启动 */
renderProcedural();
loadFiles().catch((e) => {
  grid.innerHTML = `<div style="color:#ff8f8f">加载失败：${e.message}</div>`;
});
loadBackups();
window.__tex = { loadFiles, loadBackups, USAGE, PROCEDURAL };