import { cp, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

/**
 * 复制独立运行所需的模块及其依赖，解开 pnpm 链接，使产物可以脱离源码目录运行。
 *
 * Args:
 *   name: 模块名。
 *   fromRequire: 从哪个位置解析该模块。
 *   destination: 产物根目录，模块复制到其下的 node_modules。
 */
export async function copyDependency(name, fromRequire, destination) {
  const packagePath = fromRequire.resolve(`${name}/package.json`);
  const packageRoot = dirname(packagePath);
  const metadata = JSON.parse(await readFile(packagePath, 'utf8'));
  const target = resolve(destination, 'node_modules', name);
  await cp(packageRoot, target, {
    recursive: true,
    dereference: true,
    filter: (path) => path !== join(packageRoot, 'node_modules'),
  });
  const dependencyRequire = createRequire(packagePath);
  for (const dependency of Object.keys(metadata.dependencies ?? {})) {
    await copyDependency(dependency, dependencyRequire, target);
  }
}
