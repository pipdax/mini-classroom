import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRuntime } from './runtime';

// 容器入口：页面与接口同源提供，与安装版一致；打包后页面和迁移目录与本文件放在一起。
const resourceRoot = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT ?? 6201);

const runtime = await startRuntime({
  dbPath: process.env.DB_PATH ?? '/data/weiketang.sqlite',
  // 容器内必须监听所有地址才能接收端口映射的请求；访问范围由宿主端口映射（只映射到 127.0.0.1）限制。
  hostname: '0.0.0.0',
  port,
  webRoot: join(resourceRoot, 'web'),
  migrationsFolder: join(resourceRoot, 'migrations'),
});

console.log(`微课堂容器服务已启动，容器内端口 ${runtime.port}；请在宿主机浏览器打开映射后的 127.0.0.1 地址`);

function shutdown() {
  void runtime.stop().then(() => process.exit(0)).catch((error) => {
    console.error('停止服务失败：', error);
    process.exit(1);
  });
  // 有长连接未断开时不无限等待
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
