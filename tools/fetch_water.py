#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 OSM 里的水面 relation（multipolygon）抓下来，存成 data/water_extra.json。

只查 way 会漏掉湖——思援湖在 OSM 里是 relation(outer + inner 小岛)，
之前只拉了 way["natural"="water"]，所以地图上思援桥下面是空的。
"""
import json
import math
import os
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
LAT0, LON0 = 25.31440, 110.41150
M_LAT = 110950.0
M_LON = 111320.0 * math.cos(math.radians(LAT0))

QUERY = """[out:json][timeout:90];
(
  rel["natural"="water"](25.295,110.395,25.335,110.425);
  rel["water"](25.295,110.395,25.335,110.425);
);
out geom;"""


def fetch():
    data = urllib.parse.urlencode({"data": QUERY}).encode()
    req = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=data,
        headers={"User-Agent": "guet-campus-game/1.0"},
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def proj(lat, lon):
    return [round((lon - LON0) * M_LON, 2), round(-(lat - LAT0) * M_LAT, 2)]


def main():
    raw = fetch()
    out = []
    for e in raw["elements"]:
        if e["type"] != "relation":
            continue
        tags = e.get("tags", {})
        outer, inner = [], []
        for m in e.get("members", []):
            g = m.get("geometry") or []
            if len(g) < 3:
                continue
            pts = [proj(p["lat"], p["lon"]) for p in g]
            (outer if m.get("role") == "outer" else inner).append(pts)
        outer.sort(key=len, reverse=True)
        if not outer:
            continue
        out.append({
            "name": tags.get("name", ""),
            "p": outer[0],
            "holes": [h for h in inner if len(h) >= 3],
        })
    with open(os.path.join(DATA, "water_extra.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    for w in out:
        print(f"{w['name']}: {len(w['p'])} 点, {len(w['holes'])} 个洞")


if __name__ == "__main__":
    main()
