# 生产镜像：不需要 Node 依赖，直接用项目内置的 Node HTTP + WebSocket 服务
FROM node:22-alpine

WORKDIR /app
COPY . .

ENV HOST=0.0.0.0 \
    PORT=8123 \
    TICK=15 \
    AOI=140 \
    MAX_PLAYERS=100

EXPOSE 8123

CMD ["node", "server/index.mjs"]
