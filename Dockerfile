# 微课堂容器镜像：本机单用户使用，用于不安装 Node.js 也能体验界面。
# 没有登录认证，只能映射到宿主的 127.0.0.1，不要开放到局域网或公网。

# ---------- 构建：安装依赖、构建页面、打包服务端 ----------
FROM node:24-bookworm-slim AS build
# better-sqlite3 没有匹配的预编译包时从源码编译
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.11.0
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
COPY patches ./patches
# 容器不需要 Electron 本体，跳过它的二进制下载
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:container

# ---------- 运行：只带打包产物 ----------
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
  PORT=6201 \
  DB_PATH=/data/weiketang.sqlite
WORKDIR /app
COPY --from=build /app/dist/container ./
# 数据目录归运行用户所有，命名卷首次挂载时继承该权限
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 6201
CMD ["node", "server.mjs"]
