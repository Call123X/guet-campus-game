// 地面高度采样：路面、人行道、台阶各有各的高度，人物走上去会真的"踩高"
// 用均匀网格把线段/多边形分桶，查询时只看附近几个格子

const CELL = 24;

function key(x, z) {
  return (Math.floor(x / CELL) + 2000) * 8000 + (Math.floor(z / CELL) + 2000);
}

function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx, qz = az + t * dz;
  return { d: Math.hypot(px - qx, pz - qz), t };
}

function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export class Heights {
  constructor(data, terrain = null) {
    this.terrain = terrain;
    this.decks = [];        // 湖上木栈道，走上去要抬高
    // 带洞的水面（湖心岛），预先算好包围盒
    this.water = (data.water || []).filter((w) => Array.isArray(w.holes) && w.holes.length)
      .map((w) => {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const [x, z] of w.p) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        return { p: w.p, holes: w.holes, level: w.level, minX, maxX, minZ, maxZ };
      });
    this.grid = new Map();
    this.roads = [];      // {p, w, walk, kind}
    this.steps = [];      // {p, w}
    this.flats = [];      // {p, h}

    for (const r of data.roads) {
      if (r.k === 'river') continue;
      const wide = ['secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service'].includes(r.k);
      const rec = {
        p: r.p,
        w: r.w,
        walk: wide && r.w >= 5 ? 1.7 : 0,
        steps: r.k === 'steps',
      };
      if (rec.steps) this.steps.push(rec); else this.roads.push(rec);
      this._insert(rec.p, rec);
    }
    // 铺装的地块（广场、停车场、球场）比草地高一点
    for (const g of data.ground) {
      if (g.k === 'green' || g.k === 'forest') continue;
      const rec = { p: g.p, h: g.k === 'flowerbed' ? 0.62 : 0.16 };
      this.flats.push(rec);
      this._insertPoly(rec.p, rec);
    }
    for (const g of data.ground) {
      if (g.k !== 'green' && g.k !== 'forest') continue;
      const rec = { p: g.p, h: 0.09 };
      this.flats.push(rec);
      this._insertPoly(rec.p, rec);
    }
    for (const p of data.pitches) {
      const rec = { p: p.p, h: 0.14 };
      this.flats.push(rec);
      this._insertPoly(rec.p, rec);
    }
  }

  _cells(pts) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    minX -= 12; maxX += 12; minZ -= 12; maxZ += 12;
    const set = [];
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
      for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
        set.push((x + 2000) * 8000 + (z + 2000));
      }
    }
    return set;
  }

  _insert(pts, rec) {
    for (const k of this._cells(pts)) {
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, (arr = []));
      arr.push(rec);
    }
  }

  _insertPoly(pts, rec) { this._insert(pts, rec); }

  /** 该点是否在某片湖的湖心岛上（岛顶比水面高 0.55） */
  islandHeight(x, z) {
    const ws = this.water || [];
    for (const w of ws) {
      if (!Array.isArray(w.holes) || !w.holes.length) continue;
      if (w.level === undefined) continue;
      if (x < w.minX || x > w.maxX || z < w.minZ || z > w.maxZ) continue;
      for (const h of w.holes) {
        if (pointInPoly(x, z, h)) return w.level + 0.55;
      }
    }
    return null;
  }

  /** 返回该点的地面高度（米）：地形 + 表面高差 */
  sample(x, z) {
    const base = this.terrain ? this.terrain.sample(x, z) : 0;
    const arr = this.grid.get(key(x, z));
    if (!arr) return base;
    let h = 0;
    for (const rec of arr) {
      if (rec.h !== undefined) {
        if (!pointInPoly(x, z, rec.p)) continue;
        if (rec.h > h) h = rec.h;
        continue;
      }
      // 道路：算到中心线的距离（整条折线都要看，不能只看第一段）
      const half = rec.w / 2;
      const outer = half + (rec.walk || 0);
      for (let i = 1; i < rec.p.length; i++) {
        const a = rec.p[i - 1], b = rec.p[i];
        const { d, t } = segDist(x, z, a[0], a[1], b[0], b[1]);
        if (d > outer + 1.2) continue;
        if (rec.steps) {
          const stairH = this._stepHeight(rec, x, z, i, a, b);
          if (d <= half + 0.9 && stairH > h) { h = stairH; break; }
        } else if (d <= half) {
          // 沥青基准 0，不用动
          break;
        } else if (d <= outer) {
          if (0.22 > h) h = 0.22;
          break;
        } else if (d <= outer + 0.9) {
          if (0.18 > h) h = 0.18;              // 人行道外侧的缓坡
          break;
        }
        // 只有真的落在这一段的范围内才 break；否则继续看后面的折线段，
        // 不然一条路的前几段离得远，整条路的人行道高度就丢了（人行道会悬空）。
      }
    }
    let out = base + h;
    // 湖心岛：地形是挖下去的，但岛顶有独立几何，人应该踩在岛面上
    const isl = this.islandHeight(x, z);
    if (isl !== null && isl > out) out = isl;
    // 木栈道：在桥面范围内直接取桥面高度
    for (const d of this.decks) {
      let near = false;
      for (let i = 1; i < d.p.length; i++) {
        const a = d.p[i - 1], b2 = d.p[i];
        if (segDist(x, z, a[0], a[1], b2[0], b2[1]).d < d.w / 2 + 0.4) { near = true; break; }
      }
      if (near && d.y > out) out = d.y;
    }
    return out;
  }

  _stepHeight(rec, x, z, i, a, b) {
    const total = this._lenCache?.get(rec) ?? this._totalLen(rec);
    let acc = 0;
    for (let k = 1; k < i; k++) {
      acc += Math.hypot(rec.p[k][0] - rec.p[k - 1][0], rec.p[k][1] - rec.p[k - 1][1]);
    }
    const { d, t } = segDist(x, z, a[0], a[1], b[0], b[1]);
    if (d > rec.w / 2 + 0.9) return 0;
    const s = acc + t * Math.hypot(b[0] - a[0], b[1] - a[1]);
    const riser = 0.12, tread = 0.34;
    const n = Math.min(6, Math.floor(total / tread));
    if (n < 2) return 0.22;
    const level = Math.min(n, Math.floor(s / (total / n)) + 1);
    return 0.22 + level * riser;
  }

  _totalLen(rec) {
    let L = 0;
    for (let i = 1; i < rec.p.length; i++) {
      L += Math.hypot(rec.p[i][0] - rec.p[i - 1][0], rec.p[i][1] - rec.p[i - 1][1]);
    }
    this._lenCache = this._lenCache || new Map();
    this._lenCache.set(rec, L);
    return L;
  }

  /** 台阶的总高度，给建几何用 */
  stepTotal(rec) {
    const L = this._totalLen(rec);
    const n = Math.min(6, Math.floor(L / 0.34));
    return n >= 2 ? n * 0.12 : 0;
  }

  stepCount(rec) {
    const L = this._totalLen(rec);
    return Math.min(6, Math.floor(L / 0.34));
  }
}