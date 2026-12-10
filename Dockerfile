# 微课堂容器镜像：本机单用户使用，用于不安装 Node.js 也能体验界面。
# 没有登录认证，只能映射到宿主的 127.0.0.1，不要开放到局域网或公网。

# ---------- 构建：安装依赖、构建页面、打包服务端 ----------
FROM node:24-bookworm-slim AS build
RUN npm install --global pnpm@10.11.0
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
COPY patches ./patches
# 跳过全部安装脚本：better-sqlite3 自带预编译文件，不用 node-gyp 从源码编译；
# 容器也不需要 Electron 本体。esbuild、Vite 的原生二进制来自可选依赖，不依赖安装脚本。
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN pnpm build:container

# ---------- 运行：只带打包产物 ----------
# Alpine 比 Debian slim 小约 100MB；better-sqlite3 在运行时自动选用 musl 预编译文件
FROM node:24-alpine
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
