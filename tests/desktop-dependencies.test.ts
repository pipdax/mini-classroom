import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'));
const asar = appBuilderRequire('@electron/asar');
const rebuildRequire = createRequire(appBuilderRequire.resolve('@electron/rebuild'));
const nodeGypCli = rebuildRequire.resolve('node-gyp/bin/node-gyp.js');
const tar = appBuilderRequire('tar');
const execFileAsync = promisify(execFile);
const cleanups: Array<() => Promise<void>> = [];
const version = '24.0.0';
const header = '#define MINI_CLASSROOM_HEADER_FIXTURE 1\n';

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('桌面内容归档', () => {
  it('保留应用内容与原生模块，并排除明确禁止打包的配置文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mini-classroom-asar-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'app');
    await mkdir(join(source, 'native'), { recursive: true });
    const entry = 'console.log("微课堂");\n';
    const native = Buffer.from('原生模块测试内容');
    await writeFile(join(source, 'main.mjs'), entry);
    await writeFile(join(source, 'native/addon.node'), native);
    await writeFile(join(source, '.env'), '不应进入安装包的配置');
    const archive = join(root, 'app.asar');

    await asar.createPackageWithOptions(source, archive, {
      unpack: '**/*.node',
      globOptions: { ignore: ['**/.env'] },
    });

    // ASAR 返回当前系统的路径格式，Windows 使用反斜杠。
    expect(asar.listPackage(archive).sort()).toEqual([
      join(sep, 'main.mjs'),
      join(sep, 'native'),
      join(sep, 'native', 'addon.node'),
    ]);
    expect(asar.extractFile(archive, 'main.mjs').toString('utf8')).toBe(entry);
    expect(asar.statFile(archive, 'native/addon.node').unpacked).toBe(true);
    expect(await readFile(join(`${archive}.unpacked`, 'native/addon.node'))).toEqual(native);
    const extracted = join(root, 'extracted');
    asar.extractAll(archive, extracted);
    expect(await readFile(join(extracted, 'main.mjs'), 'utf8')).toBe(entry);
    expect(await readFile(join(extracted, 'native/addon.node'))).toEqual(native);
    expect(existsSync(join(extracted, '.env'))).toBe(false);
  });
});

/** 提供本机头文件镜像，验证真实安装入口的解压、文件筛选和校验值检查。 */
async function headerMirror(failure?: 'checksum' | 'archive') {
  const root = await mkdtemp(join(tmpdir(), 'mini-classroom-headers-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const archiveRoot = `node-v${version}`;
  const include = join(root, archiveRoot, 'include/node');
  await mkdir(include, { recursive: true });
  await writeFile(join(include, 'node.h'), header);
  await writeFile(join(include, 'config.gypi'), '{}\n');
  await writeFile(join(include, 'README.txt'), '不应作为编译头文件安装');
  const archiveName = `node-v${version}-headers.tar.gz`;
  const archivePath = join(root, archiveName);
  await tar.create({ cwd: root, file: archivePath, gzip: true }, [archiveRoot]);
  const archive = failure === 'archive' ? Buffer.from('invalid tar archive') : await readFile(archivePath);
  const library = Buffer.from('Windows 编译库测试内容');
  const checksum = (content: Buffer) => createHash('sha256').update(content).digest('hex');
  const archiveChecksum = failure === 'checksum' ? '0'.repeat(64) : checksum(archive);
  const manifest = [
    `${archiveChecksum}  ${archiveName}`,
    ...['x86', 'x64', 'arm64'].map(arch => `${checksum(library)}  win-${arch}/node.lib`),
  ].join('\n');
  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    requests.push(path);
    if (path === `/v${version}/${archiveName}`) response.end(archive);
    else if (path === `/v${version}/SHASUMS256.txt`) response.end(manifest);
    else if (/\/win-(x86|x64|arm64)\/node\.lib$/.test(path)) response.end(library);
    else { response.writeHead(404); response.end(); }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  cleanups.push(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  }));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('头文件镜像未取得监听端口');
  const cache = join(root, 'cache');
  const install = (local = false) => execFileAsync(process.execPath, [
    nodeGypCli, 'install', `--target=${version}`, `--devdir=${cache}`,
    `--dist-url=http://127.0.0.1:${address.port}`, '--noproxy=127.0.0.1',
    ...(local ? [`--tarball=${archivePath}`] : []),
  ], { timeout: 10_000 });
  return { install, installed: join(cache, version), requests, archiveName };
}

describe('桌面构建依赖兼容性', () => {
  it.each([false, true])('从本机归档或下载流安装头文件（本机归档：%s）', async local => {
    const { install, installed, requests, archiveName } = await headerMirror();
    await install(local);
    expect(await readFile(join(installed, 'include/node/node.h'), 'utf8')).toBe(header);
    expect(await readFile(join(installed, 'include/node/config.gypi'), 'utf8')).toBe('{}\n');
    expect(existsSync(join(installed, 'include/node/README.txt'))).toBe(false);
    expect(Number(await readFile(join(installed, 'installVersion'), 'utf8'))).toBeGreaterThan(0);
    expect(requests.includes(`/v${version}/${archiveName}`)).toBe(!local);
  });

  it('下载内容与校验值不符时拒绝安装并回滚', async () => {
    const { install, installed } = await headerMirror('checksum');
    await expect(install()).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('not match remote') });
    expect(existsSync(installed)).toBe(false);
  });

  it('损坏的下载归档不能留下可复用的安装结果', async () => {
    const { install, installed } = await headerMirror('archive');
    await expect(install()).rejects.toMatchObject({ code: 1 });
    expect(existsSync(installed)).toBe(false);
  });
});
