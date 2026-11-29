#!/bin/sh
# 用 Node 起本地服务（会带 no-cache 头，避免浏览器拿着旧文件不更新）
cd "$(dirname "$0")" || exit 1
PORT=8123
echo "服务： http://127.0.0.1:$PORT/"
node server/index.mjs &
SRV=$!
sleep 1
open "http://127.0.0.1:$PORT/"
wait $SRV
