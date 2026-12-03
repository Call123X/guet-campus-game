#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Overpass 抓取工具：多个镜像 + 失败重试 + 指数退避。
Overpass 公共实例经常 502（队列满），单次 curl 很容易失败。

用法：
  python3 tools/osm_fetch.py <输出文件> "<Overpass QL>"
  python3 tools/osm_fetch.py --bbox 22.85,108.24,22.88,108.27 --out data/area.json
"""
import json
import os
import random
import sys
import time
import urllib.parse
import urllib.request

ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.osm.jp/api/interpreter",
]

UA = "guet-campus-map/1.0 (educational, contact: local)"


def fetch(query, tries=8, verbose=True):
    last = None
    for i in range(tries):
        ep = ENDPOINTS[i % len(ENDPOINTS)]
        try:
            data = urllib.parse.urlencode({"data": query}).encode()
            req = urllib.request.Request(ep, data=data, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=150) as r:
                body = r.read()
            j = json.loads(body)
            if verbose:
                print(f"  ✓ {ep.split('/')[2]}  {len(body)/1024:.0f} KB")
            return j
        except Exception as e:
            last = e
            wait = min(45, 4 * (2 ** i)) + random.uniform(0, 3)
            if verbose:
                print(f"  ✗ {ep.split('/')[2]}: {str(e)[:60]}  等 {wait:.0f}s 重试 ({i+1}/{tries})")
            time.sleep(wait)
    raise RuntimeError(f"所有镜像都失败: {last}")


def bbox_query(s, w, n, e, extra=""):
    """拉取区域内的建筑/道路/水系/绿地/标注"""
    return f"""[out:json][timeout:180];
(
  way["building"]({s},{w},{n},{e});
  way["highway"]({s},{w},{n},{e});
  way["waterway"]({s},{w},{n},{e});
  way["natural"="water"]({s},{w},{n},{e});
  way["landuse"]({s},{w},{n},{e});
  way["leisure"]({s},{w},{n},{e});
  way["amenity"]({s},{w},{n},{e});
  way["barrier"="wall"]({s},{w},{n},{e});
  node["place"]({s},{w},{n},{e});
  node["amenity"~"university|college|library|canteen|hospital|parking"]({s},{w},{n},{e});
  node["entrance"]({s},{w},{n},{e});
);
out geom tags;{extra}"""


def main():
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return
    out = None
    if "--out" in args:
        i = args.index("--out")
        out = args[i + 1]
        del args[i:i + 2]

    if args and args[0] == "--bbox":
        s, w, n, e = [float(x) for x in args[1].split(",")]
        q = bbox_query(s, w, n, e)
        out = out or "data/osm_area.json"
    else:
        out = out or args[0]
        q = args[1] if len(args) > 1 else sys.stdin.read()

    print(f"抓取中…（{len(q)} 字节查询）")
    j = fetch(q)
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(j, f, ensure_ascii=False)
    n = len(j.get("elements", []))
    size = os.path.getsize(out) / 1024
    print(f"写出 {out}  {n} 个元素  {size:.0f} KB")


if __name__ == "__main__":
    main()