#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 DEM 高程瓦片转成游戏用的高度网格。

数据源：AWS Terrain Tiles (Mapzen terrarium)，公开数据集，署名即可使用
  https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
编码：height = (R*256 + G + B/256) - 32768 （米）

输出：
  data/terrain.json  元信息（范围、步长、参考高程、统计）
  data/terrain.bin   Int16 高度网格，行优先（先 z 后 x），单位米，已减去参考高程
"""
import json
import math
import os
import urllib.request

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(ROOT, "data")
CACHE = os.path.join(DATA, "dem_cache")

Z = 15
TILE = 256
STEP = 15.0            # 网格步长（米）
HALF = 2400.0          # 覆盖 ±2400m

LAT0 = 25.31440
LON0 = 110.41150
M_PER_DEG_LAT = 110950.0
M_PER_DEG_LON = 111320.0 * math.cos(math.radians(LAT0))

# 取一块比校区大得多的范围
LAT_MIN, LAT_MAX = 25.255, 25.385
LON_MIN, LON_MAX = 110.345, 110.478


def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def fetch_tiles():
    os.makedirs(CACHE, exist_ok=True)
    x0, y0 = tile_xy(LAT_MAX, LON_MIN, Z)
    x1, y1 = tile_xy(LAT_MIN, LON_MAX, Z)
    tx0, tx1 = int(x0), int(x1)
    ty0, ty1 = int(y0), int(y1)
    urls = []
    for x in range(tx0, tx1 + 1):
        for y in range(ty0, ty1 + 1):
            fn = os.path.join(CACHE, f"{Z}_{x}_{y}.png")
            urls.append((x, y, fn))
    for x, y, fn in urls:
        if os.path.exists(fn) and os.path.getsize(fn) > 500:
            continue
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png"
        for _ in range(4):
            try:
                urllib.request.urlretrieve(url, fn)
                break
            except Exception:
                continue
    return tx0, ty0, tx1, ty1


def build_mosaic(tx0, ty0, tx1, ty1):
    W = (tx1 - tx0 + 1) * TILE
    H = (ty1 - ty0 + 1) * TILE
    mosaic = np.zeros((H, W), dtype=np.float32)
    for j, y in enumerate(range(ty0, ty1 + 1)):
        for i, x in enumerate(range(tx0, tx1 + 1)):
            fn = os.path.join(CACHE, f"{Z}_{x}_{y}.png")
            if not os.path.exists(fn):
                continue
            im = np.asarray(Image.open(fn).convert("RGB")).astype(np.float32)
            h = (im[:, :, 0] * 256 + im[:, :, 1] + im[:, :, 2] / 256) - 32768
            mosaic[j * TILE:(j + 1) * TILE, i * TILE:(i + 1) * TILE] = h
    return mosaic


def main():
    tx0, ty0, tx1, ty1 = fetch_tiles()
    mosaic = build_mosaic(tx0, ty0, tx1, ty1)

    n = MAX = int(2 ** Z) * TILE
    N = 2 ** Z

    def latlon_to_px(lat, lon):
        x, y = tile_xy(lat, lon, Z)
        return x * TILE - tx0 * TILE, y * TILE - ty0 * TILE

    def sample_px(px, py):
        px = min(max(px, 0), mosaic.shape[1] - 1)
        py = min(max(py, 0), mosaic.shape[0] - 1)
        x0, y0 = int(px), int(py)
        fx, fy = px - x0, py - y0
        x1 = min(x0 + 1, mosaic.shape[1] - 1)
        y1 = min(y0 + 1, mosaic.shape[0] - 1)
        a = mosaic[y0, x0] * (1 - fx) + mosaic[y0, x1] * fx
        b = mosaic[y1, x0] * (1 - fx) + mosaic[y1, x1] * fx
        return float(a * (1 - fy) + b * fy)

    # 目标网格：以校园中心为原点，x 东 z 南，单位米
    count = int(2 * HALF / STEP) + 1
    grid = np.zeros((count, count), dtype=np.float32)

    for iz in range(count):
        z = -HALF + iz * STEP
        lat = LAT0 - z / M_PER_DEG_LAT
        for ix in range(count):
            x = -HALF + ix * STEP
            lon = LON0 + x / M_PER_DEG_LON
            px, py = latlon_to_px(lat, lon)
            grid[iz, ix] = sample_px(px, py)

    # 参考高程：校园中心附近取平均，让校园大致落在 0
    ci = count // 2
    span = int(150 / STEP)
    ref = float(grid[ci - span:ci + span, ci - span:ci + span].mean())

    # 轻度平滑，去掉 SRTM 的台阶感（3x3 两次）
    def smooth(a):
        p = np.pad(a, 1, mode="edge")
        return (p[:-2, :-2] + p[:-2, 1:-1] + p[:-2, 2:] +
                p[1:-1, :-2] + p[1:-1, 1:-1] + p[1:-1, 2:] +
                p[2:, :-2] + p[2:, 1:-1] + p[2:, 2:]) / 9.0

    grid = smooth(smooth(grid))

    rel = (grid - ref).astype(np.int16)

    meta = {
        "source": "AWS Terrain Tiles (Mapzen terrarium) z=15",
        "note": "高度为 SRTM/3DEP 合成，精度约 30m；已做轻度平滑并减去参考高程",
        "step": STEP,
        "half": HALF,
        "count": count,
        "ref_elevation": round(ref, 1),
        "min": int(rel.min()),
        "max": int(rel.max()),
    }
    with open(os.path.join(DATA, "terrain.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)
    rel.tofile(os.path.join(DATA, "terrain.bin"))
    size = os.path.getsize(os.path.join(DATA, "terrain.bin"))
    print(f"网格 {count}x{count}  步长 {STEP}m  覆盖 ±{HALF/1000:.1f}km")
    print(f"参考高程 {ref:.0f} m   相对高度 {rel.min()} ~ {rel.max()} m")
    print(f"写出 data/terrain.bin {size/1024:.0f} KB")


if __name__ == "__main__":
    main()