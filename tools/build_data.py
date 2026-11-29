#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 OpenStreetMap 导出的原始数据转成游戏用的精简 JSON。

输入：
  data/wide_osm.json           校区 + 周边约 8×7km 的 Overpass 结果
  data/campus_boundary_raw.json 校园边界（way 606118480 的 geom）

输出：
  data/campus.json             {meta, buildings, roads, water, ground, pitches, labels, shops}

坐标系：以校园中心为原点的局部平面坐标，单位米。
  x = 东，z = 南（所以 z 取负的纬度增量），y 向上。

只依赖 Python 标准库。
"""
import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(ROOT, "data")

LAT0 = 25.31440
LON0 = 110.41150
M_PER_DEG_LAT = 110950.0
M_PER_DEG_LON = 111320.0 * math.cos(math.radians(LAT0))

# 南门外的学生街，沿"灵朝线"摆
STREET_GATE = (225.0, 800.0)


def project(lat, lon):
    return (round((lon - LON0) * M_PER_DEG_LON, 2),
            round(-(lat - LAT0) * M_PER_DEG_LAT, 2))


def ring_area(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % n]
        a += x1 * z2 - x2 * z1
    return a / 2.0


def point_in_poly(x, z, pts):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, zi = pts[i]
        xj, zj = pts[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def clean_ring(pts):
    out = []
    for p in pts:
        if not out or (abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1])) > 0.05:
            out.append(p)
    if len(out) > 1 and (abs(out[0][0] - out[-1][0]) + abs(out[0][1] - out[-1][1])) < 0.05:
        out.pop()
    dedup = []
    for p in out:
        if not dedup or math.dist(p, dedup[-1]) > 0.4:
            dedup.append(p)
    if len(dedup) > 2 and math.dist(dedup[0], dedup[-1]) <= 0.4:
        dedup.pop()
    return dedup


# ---------------------------------------------------------------- 建筑
LEVEL_H = 3.3
DEFAULT_HEIGHT = {
    "dormitory": 21.0, "apartments": 27.0, "university": 16.5, "college": 16.5,
    "school": 15.0, "stadium": 13.0, "sports_hall": 12.0, "commercial": 12.0,
    "retail": 9.0, "canteen": 12.0, "hospital": 15.0, "yes": 11.0,
    "house": 7.0, "garage": 4.0, "shed": 3.5, "roof": 4.0, "construction": 6.0,
    # 村里/校外的房子
    "village": 7.5,
}

COLORS = {
    "dormitory": "#d8c9b4", "apartments": "#cfc6ba", "university": "#c9ced3",
    "college": "#cbd0d6", "school": "#d3d0c6", "stadium": "#c2cad2",
    "sports_hall": "#bfc9d3", "commercial": "#d9cdbb", "retail": "#d5c8b6",
    "yes": "#cdc9c2", "house": "#d7cfc2", "garage": "#b9b6b0",
    "shed": "#b7b2a9", "roof": "#b1aca4", "construction": "#b5a89a",
    "village": "#ddd6c8",
}
FALLBACK_COLOR = "#cbc7c0"


def building_height(tags, kind):
    lv = tags.get("building:levels")
    if lv:
        try:
            f = float(str(lv).split(";")[0])
            if 1 <= f <= 30:
                return round(f * LEVEL_H, 2), int(f)
        except ValueError:
            pass
    h = DEFAULT_HEIGHT.get(kind, 11.0)
    return h, max(1, int(round(h / LEVEL_H)))


# ---------------------------------------------------------------- 道路
ROAD_WIDTH = {
    "motorway": 18, "trunk": 16, "primary": 14, "secondary": 12,
    "tertiary": 10, "residential": 8, "unclassified": 7.5,
    "living_street": 6, "pedestrian": 7, "service": 5.5,
    "track": 4, "footway": 2.6, "path": 2.2, "cycleway": 2.4,
    "steps": 5.0,
}
ROAD_SKIP = {"construction", "proposed", "raceway", "corridor", "platform", "bus_stop"}


# ------------------------------------------------------------ 学生街
SHOP_NAMES = [
    ("学友超市", "#e2483d"), ("蜜雪冰城", "#f3f5f7"), ("打印·复印·论文排版", "#2f6fb5"),
    ("菜鸟驿站", "#f0a01e"), ("麻辣烫", "#c8342b"), ("烧烤大排档", "#e06a1b"),
    ("理发造型", "#2b2f36"), ("网咖·电竞", "#3a2f8f"), ("水果捞", "#3fa14a"),
    ("炸鸡汉堡", "#d8392f"), ("螺蛳粉", "#e8b21c"), ("眼镜店", "#1f6fb2"),
    ("早餐·包子粥", "#e5d9b8"), ("台球厅", "#227a4b"), ("手机维修", "#444a52"),
    ("奶茶·柠檬茶", "#f2c14e"), ("快递代收", "#e06f2b"), ("文具书店", "#2f8f6a"),
]


def road_points(raw):
    """把 named 道路的几何抽出来，投影到局部坐标"""
    out = []
    for el in raw.get("elements", []):
        tags = el.get("tags") or {}
        if tags.get("highway") != "secondary":
            continue
        if tags.get("name") != "灵朝线":
            continue
        geom = el.get("geometry") or []
        if len(geom) < 2:
            continue
        out.append([project(p["lat"], p["lon"]) for p in geom])
    return out


def build_student_street(raw):
    """沿南门外的灵朝线摆一排小店。OSM 里没有这条商业街，属于程序化补全。"""
    gx, gz = STREET_GATE
    lines = road_points(raw)
    if not lines:
        return []

    # 找出离校门最近的那条路段，作为街道轴线
    best = None
    for g in lines:
        for i in range(len(g) - 1):
            a, b = g[i], g[i + 1]
            mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            d = math.dist(mid, (gx, gz))
            if best is None or d < best[0]:
                best = (d, a, b, g)
    if best is None:
        return []
    _, a, b, line = best
    dx, dz = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dz)
    if L < 1e-3:
        return []
    ux, uz = dx / L, dz / L
    nx, nz = -uz, ux
    if nz < 0:                 # 法线朝南（背离校园）
        nx, nz = -nx, -nz

    # 沿这条线向两边各铺 90m，每 12m 一间
    shops = []
    idx = 0
    step = 12.0
    for k in range(-7, 8):
        if idx >= len(SHOP_NAMES):
            break
        cx0 = a[0] + ux * (k * step) + nx * 13.0
        cz0 = a[1] + uz * (k * step) + nz * 13.0
        w, depth, h = 9.2, 8.5, 7.0 + (idx % 3) * 0.6
        hw = w / 2
        front_c = (cx0 - nx * (depth / 2), cz0 - nz * (depth / 2))
        back_c = (cx0 + nx * (depth / 2), cz0 + nz * (depth / 2))
        front = [[front_c[0] + ux * hw, front_c[1] + uz * hw],
                 [front_c[0] - ux * hw, front_c[1] - uz * hw]]
        back = [[back_c[0] + ux * hw, back_c[1] + uz * hw],
                [back_c[0] - ux * hw, back_c[1] - uz * hw]]
        poly = [front[0], back[0], back[1], front[1]]
        name, color = SHOP_NAMES[idx % len(SHOP_NAMES)]
        shops.append({
            "p": [[round(x, 2), round(z, 2)] for x, z in poly],
            "h": round(h, 2), "f": 2, "k": "retail", "c": "#e6dfd2",
            "n": name,
            "front": [[round(x, 2), round(z, 2)] for x, z in front],
            "sign": {"i": idx % len(SHOP_NAMES), "c": color, "n": name},
        })
        idx += 1
    return shops



def dist_point_seg(px, pz, seg):
    ax, az, bx, bz = seg
    dx, dz = bx - ax, bz - az
    l2 = dx * dx + dz * dz
    if l2 < 1e-9:
        return math.hypot(px - ax, pz - az)
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def add_doors(buildings, roads):
    """给每栋能进的楼找一个"门口"：朝向最近道路的那条边的中点。"""
    segs = []
    for r in roads:
        if r.get("water") or r["w"] < 2:
            continue
        p = r["p"]
        for i in range(len(p) - 1):
            a, b = p[i], p[i + 1]
            if math.dist(a, b) < 1.0:
                continue
            segs.append((a[0], a[1], b[0], b[1]))
    if not segs:
        return 0

    count = 0
    for b in buildings:
        if not b.get("n") or b["h"] < 5:
            continue
        if b["k"] in ("shed", "garage", "roof", "construction", "stadium", "sports_hall"):
            continue
        pts = b["p"]
        cx = sum(x for x, z in pts) / len(pts)
        cz = sum(z for x, z in pts) / len(pts)
        near = [s for s in segs
                if min(abs(s[0] - cx), abs(s[2] - cx)) < 70
                and min(abs(s[1] - cz), abs(s[3] - cz)) < 70]
        if not near:
            continue
        best = None
        for i in range(len(pts)):
            a, bb = pts[i], pts[(i + 1) % len(pts)]
            elen = math.dist(a, bb)
            if elen < 4:
                continue
            mx, mz = (a[0] + bb[0]) / 2, (a[1] + bb[1]) / 2
            d = min(dist_point_seg(mx, mz, s) for s in near)
            if best is None or d < best[0]:
                best = (d, mx, mz, a, bb, elen)
        if best is None or best[0] > 60:
            continue
        d, mx, mz, a, bb, elen = best
        ex, ez = bb[0] - a[0], bb[1] - a[1]
        nx, nz = ez, -ex
        L = math.hypot(nx, nz) or 1
        nx, nz = nx / L, nz / L
        if (mx - cx) * nx + (mz - cz) * nz < 0:
            nx, nz = -nx, -nz
        b["door"] = [round(mx + nx * 0.3, 2), round(mz + nz * 0.3, 2)]
        b["dir"] = [round(nx, 3), round(nz, 3)]
        b["dw"] = round(min(7.0, max(2.8, elen * 0.55)), 2)
        count += 1
    return count



# 校方《花江校区示意图》（2025年8月）经 OCR + 锚点拟合投影到本地坐标的点位。
# 拟合残差约 20–50 m（示意图本身是变形的不按比例图），只用于补全地物位置与标注。
CAMPUS_POI = [
    ("孔子雕像", 303, -217, "statue"),
    ("校训石", 301, 151, "stone"),
    ("商业街", 122, -593, "street"),
    ("北门", 1, -890, "gate"),
    ("南门", 284, 821, "gate"),
    ("花江桥", 650, -815, "bridge"),
    ("科技广场", 399, 593, "square"),
    ("师生广场", 392, 371, "square"),
    ("明学广场", -75, 483, "square"),
    ("正德广场", 303, -299, "square"),
    ("桃李园", -558, -696, "park"),
    ("体育馆（在建）", -336, 184, "sports"),
    ("净水厂", 467, -423, "utility"),
    ("变电站", 577, 498, "utility"),
    ("变电站（南）", 530, 591, "utility"),
    ("停车场（北）", 351, -6, "parking"),
    ("停车场（中）", 82, 192, "parking"),
    ("校友林（东）", 521, -163, "park"),
    ("校友林（西）", -321, -340, "park"),
    ("思援桥", -55, -213, "bridge"),
    ("思源桥", 445, 60, "bridge"),
    ("行政楼", -78, 669, "building"),
]

# 图书馆：OSM 缺失这个地物，按示意图位置（相思湖西侧、正德路东侧）补一个 C 形脚印。
LIBRARY_POLY = [
    [164.0, -213.0], [242.0, -213.0], [242.0, -153.0], [164.0, -153.0],
    [164.0, -175.0], [220.0, -175.0], [220.0, -191.0], [164.0, -191.0],
]


# ------------------------------------------------------------ 手补水面
# OSM 里"思援桥/思源桥"只标了桥，桥下的水面没画（或者是以 relation 形式存在，我们没拉）。
# 这里按桥的位置补两块湖面：沿着桥的走向铺开，中间给道路留出走廊，看起来就是"桥两边是湖"。
BRIDGE_LAKES = [
    ("思援桥", 150, 95),
]


def add_bridge_lakes(data):
    labels = data.get("labels", [])
    roads = data.get("roads", [])
    for name, length, width in BRIDGE_LAKES:
        lb = next((l for l in labels if l.get("n") == name and l.get("k") == "bridge"), None)
        if not lb:
            continue
        bx, bz = lb["x"], lb["z"]

        # 找离桥最近的路，用它的走向当湖的长轴
        best = None
        for r in roads:
            if r.get("k") == "river":
                continue
            pts = r["p"]
            for i in range(len(pts) - 1):
                ax, az = pts[i]
                cx, cz = pts[i + 1]
                dx, dz = cx - ax, cz - az
                l2 = dx * dx + dz * dz
                t = 0 if l2 == 0 else max(0, min(1, ((bx - ax) * dx + (bz - az) * dz) / l2))
                qx, qz = ax + t * dx, az + t * dz
                dd = math.hypot(bx - qx, bz - qz)
                if best is None or dd < best[0]:
                    best = (dd, dx / math.sqrt(l2 or 1), dz / math.sqrt(l2 or 1), r.get("w", 4))
        if not best:
            continue
        _, ux, uz, rw = best
        # 长轴沿路，短轴垂直于路
        nx, nz = -uz, ux
        corridor = rw / 2 + 3.0          # 给道路留的走廊（米）

        for side in (-1, 1):
            # 两块半椭圆，中间给道路留走廊
            ocx = bx + nx * side * (width * 0.45)
            ocz = bz + nz * side * (width * 0.45)
            poly = []
            SEG = 24
            for k in range(SEG):
                a = (k / SEG) * math.pi * 2
                du = math.cos(a) * (length * 0.5)
                dv = math.sin(a) * (width * 0.5) * (1 if side > 0 else 1)
                px = ocx + ux * du + nx * dv + nx * side * corridor * 0.5
                pz = ocz + uz * du + nz * dv + nz * side * corridor * 0.5
                poly.append([round(px, 2), round(pz, 2)])
            data["water"].append({
                "p": poly,
                "k": "water",
                "manual": name,
                "cutW": rw + 15,   # 走廊要够宽，桥的标注点离路心还有几米
            })


def main():
    with open(os.path.join(DATA, "wide_osm.json"), encoding="utf-8") as f:
        raw = json.load(f)
    with open(os.path.join(DATA, "campus_boundary_raw.json"), encoding="utf-8") as f:
        boundary_raw = json.load(f)

    geom = boundary_raw["elements"][0].get("geometry") or []
    campus = clean_ring([project(p["lat"], p["lon"]) for p in geom])

    buildings, roads, water, ground, pitches, labels = [], [], [], [], [], []

    for el in raw.get("elements", []):
        tags = el.get("tags") or {}
        geom = el.get("geometry")
        name = tags.get("name") or ""

        # 村名点：只用来做文字标签
        if el.get("type") == "node" and tags.get("place") in ("village", "hamlet", "locality"):
            lat, lon = el.get("lat"), el.get("lon")
            if lat and lon:
                x, z = project(lat, lon)
                labels.append({"x": x, "z": z, "n": name, "k": "place", "h": 6})
            continue

        if not geom or len(geom) < 2:
            continue
        pts = clean_ring([project(p["lat"], p["lon"]) for p in geom])
        if len(pts) < 2:
            continue
        closed = len(pts) >= 3
        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        inside = len(pts) >= 3 and point_in_poly(cx, cz, campus)

        if "building" in tags:
            if not closed:
                continue
            kind = tags["building"]
            if not inside:
                kind = "village"
            h, floors = building_height(tags, kind)
            h = round(h * (0.92 + ((el["id"] * 37) % 17) / 100.0), 2)
            b = {"p": pts, "h": h, "f": floors, "k": kind,
                 "c": COLORS.get(kind, FALLBACK_COLOR)}
            if name:
                b["n"] = name
            buildings.append(b)
            if name and inside:
                labels.append({"x": round(cx, 1), "z": round(cz, 1), "n": name, "k": kind, "h": h})

        elif "highway" in tags:
            hw = tags["highway"]
            if hw in ROAD_SKIP:
                continue
            if tags.get("tunnel") in ("yes", "building_passage"):
                continue
            roads.append({"p": pts, "w": ROAD_WIDTH.get(hw, 6.0), "k": hw})

        elif ("natural" in tags and tags["natural"] in ("water", "wetland")) or tags.get("water"):
            if closed:
                water.append({"p": pts, "k": tags.get("natural") or tags.get("water") or "water"})

        elif "waterway" in tags:
            if tags.get("waterway") in ("riverbank", "dock") and closed:
                water.append({"p": pts, "k": "water"})
            elif not closed and tags.get("waterway") in ("river", "stream", "canal"):
                roads.append({"p": pts, "w": 12.0 if tags["waterway"] == "river" else 7.0,
                              "k": "river", "water": True})

        elif tags.get("leisure") == "pitch":
            if closed:
                pitches.append({"p": pts, "s": tags.get("sport") or "unknown"})
                if name:
                    labels.append({"x": round(cx, 1), "z": round(cz, 1), "n": name,
                                   "k": "pitch", "h": 0})

        elif tags.get("leisure") == "swimming_pool":
            if closed:
                water.append({"p": pts, "k": "water"})

        elif tags.get("amenity") in ("parking", "parking_space"):
            if closed:
                ground.append({"p": pts, "k": "parking"})

        elif "landuse" in tags or tags.get("leisure") == "park" or tags.get("natural") in ("wood", "scrub"):
            if not closed:
                continue
            lu = tags.get("landuse") or tags.get("natural") or "park"
            if lu in ("grass", "forest", "meadow", "farmland", "orchard", "village_green", "wood", "scrub"):
                ground.append({"p": pts, "k": "forest" if lu in ("forest", "wood", "scrub") else "green"})
            elif lu in ("residential", "commercial", "construction", "industrial", "retail"):
                ground.append({"p": pts, "k": "paved"})

    shops = build_student_street(raw)
    buildings.extend(shops)

    # 图书馆（OSM 未收录）：按校方示意图补几何与门口
    lib = {
        "p": LIBRARY_POLY, "h": 16.0, "f": 4, "k": "library",
        "c": "#d8d4cc", "n": "花江校区图书馆", "library_photo": True,
        "door": [242.3, -183.0], "dir": [1.0, 0.0], "dw": 9.0,
    }
    buildings.append(lib)
    labels.append({"x": 203.0, "z": -183.0, "n": "花江校区图书馆", "k": "library", "h": 16.0})
    for nm, px, pz, pk in CAMPUS_POI:
        labels.append({"x": px, "z": pz, "n": nm, "k": pk, "h": 8.0})

    door_count = add_doors(buildings, roads)

    data = {
        "meta": {
            "name": "桂林电子科技大学 · 花江校区",
            "note": "几何来自 OpenStreetMap（ODbL 1.0）；高度为按层数的估算值，非实测。南门学生街为程序化补全。",
            "lat0": LAT0, "lon0": LON0,
            "m_per_deg_lat": M_PER_DEG_LAT,
            "m_per_deg_lon": round(M_PER_DEG_LON, 3),
            "campus": campus,
        },
        "buildings": buildings,
        "roads": roads,
        "water": water,
        "ground": ground,
        "pitches": pitches,
        "labels": labels,
        "shops": [{"name": s["n"], "color": s["sign"]["c"], "i": s["sign"]["i"]} for s in shops],
    }

    add_bridge_lakes(data)

    out = os.path.join(DATA, "campus.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    size = os.path.getsize(out)
    area = abs(ring_area(campus)) / 1e6
    lats = [25.280, 25.350]
    print(f"校园 {area:.2f} km²  建筑 {len(buildings)}（含学生街 {len(shops)} 间）  "
          f"道路 {len(roads)}  水面 {len(water)}  地面 {len(ground)}  球场 {len(pitches)}  "
          f"标签 {len(labels)}")
    print(f"门口 {door_count} 个")
    print(f"写出 {out}  ({size/1024:.0f} KB)")


if __name__ == "__main__":
    main()