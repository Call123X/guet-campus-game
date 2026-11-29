#!/bin/sh
# 双击运行：起一个本地静态服务并打开浏览器
cd "$(dirname "$0")" || exit 1
PORT=8123
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SRV=$!
sleep 1
open "http://127.0.0.1:$PORT/"
echo "服务已启动：http://127.0.0.1:$PORT/   关掉这个窗口即停止"
wait $SRV