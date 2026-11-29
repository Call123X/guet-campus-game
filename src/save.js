// 存档：先落在本机（localStorage），以后接登录只要换掉 adapter
// 结构里带版本号，后面加字段可以迁移，不会把老存档读崩

const KEY = 'guet.huajiang.save.v1';
const SCHEMA = 1;

export function emptyState() {
  return {
    v: SCHEMA,
    mode: 'solo',            // 'solo' | 'online'，接入联机后再用
    t: 0,
    pos: null,               // { x, z, y }
    yaw: 0,
    camYaw: Math.PI,
    camPitch: 0.22,
    camDist: 8,
    night: false,
    playtime: 0,             // 秒
    visited: [],             // 进过的楼名
    stats: { distance: 0 },  // 走过的距离（米）
  };
}

function migrate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = Object.assign(emptyState(), raw);
  // 以后 v1 -> v2 就在这里补字段
  if (s.v !== SCHEMA) s.v = SCHEMA;
  if (!Array.isArray(s.visited)) s.visited = [];
  if (!s.stats || typeof s.stats !== 'object') s.stats = { distance: 0 };
  return s;
}

/**
 * 存档仓库。adapter 抽象了三件事，接后端时只实现一个：
 *   read()  -> object | null
 *   write(state) -> void
 *   clear() -> void
 */
export class SaveStore {
  constructor(adapter) {
    this.adapter = adapter;
    this.lastSaved = 0;
    this.dirty = false;
  }

  load() {
    try {
      return migrate(this.adapter.read());
    } catch (e) {
      console.warn('存档读取失败，按新档处理', e);
      return null;
    }
  }

  save(state) {
    state.v = SCHEMA;
    state.t = Date.now();
    try {
      this.adapter.write(state);
      this.lastSaved = state.t;
      return true;
    } catch (e) {
      console.warn('存档写入失败', e);
      return false;
    }
  }

  clear() {
    try { this.adapter.clear(); } catch (e) { /* 忽略 */ }
  }
}

/** 本机存档：一台电脑一个浏览器一份 */
export const localAdapter = {
  read() {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  },
  write(state) {
    localStorage.setItem(KEY, JSON.stringify(state));
  },
  clear() {
    localStorage.removeItem(KEY);
  },
};

export const SAVE_KEY = KEY;