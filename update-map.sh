#!/usr/bin/env bash
# 地图更新后重新生成 campus.json；开发容器挂载了项目目录，刷新浏览器即可。
set -euo pipefail
cd "$(dirname "$0")"

python3 tools/build_data.py
printf '\n地图已生成：data/campus.json\n'
printf '开发模式：docker compose -f docker-compose.dev.yml restart guet-dev\n'
printf '生产模式：docker compose up -d --build\n'
