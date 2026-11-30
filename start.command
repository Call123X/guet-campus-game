#!/bin/sh
# 启动本地服务（Node 版：静态页面 + 联机 WebSocket + 地图/贴图编辑 API）
# 用 Node 而不是 python -m http.server，因为 python 那个不支持 WebSocket，联机会连不上。
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-8123}"

# 端口被占用就明确报出来，别让它悄悄失败
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 $PORT 已被占用："
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN | tail -n +2
  echo
  echo "多半是之前起的 python -m http.server（它不支持联机）。"
  echo "要我用 8124 端口启动吗？10 秒后自动用 8124，或按 Ctrl+C 取消。"
  sleep 10
  PORT=8124
fi

echo "服务： http://127.0.0.1:$PORT/"
PORT="$PORT" node server/index.mjs &
SRV=$!
sleep 1.2
open "http://127.0.0.1:$PORT/"
wait $SRV