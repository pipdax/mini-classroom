import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { copyDependency } from './lib/copy-dependency.mjs';

// 生成容器镜像的运行内容：打包后的服务端、前端页面、数据库迁移和必须外置的原生依赖。
// 需先运行 pnpm build:web。只从明确列出的资源生成，个人配置、数据库和日志不进入产物。
const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist/container');
const require = createRequire(import.meta.url);

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await build({
  entryPoints: [join(root, 'src/server/container.ts')],
  outfile: join(output, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['better-sqlite3', 'undici'],
  // 少数 CommonJS 依赖仍使用 require；只为打包后的 Node 入口提供标准解析器。
  banner: { js: "import { createRequire as createNodeRequire } from 'node:module'; const require = createNodeRequire(import.meta.url);" },
});
await cp(join(root, 'dist/web'), join(output, 'web'), { recursive: true });
await cp(join(root, 'src/store/migrations'), join(output, 'migrations'), { recursive: true });
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  await cp(join(root, name), join(output, name));
}
await copyDependency('better-sqlite3', require, output);
await trimSqlite(join(output, 'node_modules/better-sqlite3'));
// AI SDK 下载 URL 图片时动态加载 undici，无法由 esbuild 自动收集。
await copyDependency('undici', require, output);

/**
 * 只保留 better-sqlite3 运行时会加载的文件：lib/ 与本系统、本架构的预编译文件。
 * SQLite 源码和编译头文件只在源码编译时使用；预编译文件按 glibc / musl 都保留，
 * 因为构建阶段（Debian）与运行阶段（Alpine）的 C 库不同，由运行时自行选择。
 *
 * Args:
 *   packageRoot: 产物中 better-sqlite3 的目录。
 */
async function trimSqlite(packageRoot) {
  for (const name of ['deps', 'src', 'build', 'binding.gyp', 'node_modules']) {
    await rm(join(packageRoot, name), { recursive: true, force: true });
  }
  const prebuilds = join(packageRoot, 'prebuilds');
  for (const file of await readdir(prebuilds)) {
    // 例如 linux-arm64.node、linuxmusl-arm64.node 都以 linux 开头
    const usable = file.startsWith(process.platform) && file.endsWith(`-${process.arch}.node`);
    if (!usable) await rm(join(prebuilds, file));
  }
  if ((await readdir(prebuilds)).length === 0) {
    throw new Error(`better-sqlite3 没有 ${process.platform}-${process.arch} 的预编译文件`);
  }
}
await writeFile(join(output, 'package.json'), `${JSON.stringify({ type: 'module', private: true }, null, 2)}\n`);
console.log(`容器运行内容已生成：${output}`);
