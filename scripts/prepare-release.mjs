import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const input = resolve(process.argv[2] ?? 'dist/release-artifacts');
const output = resolve(process.argv[3] ?? 'dist/release');
if (input === output) throw new Error('发布目录不能与下载目录相同。');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const prefix = `mini-classroom-${version}`;
const groups = [
  { name: 'desktop-macOS-arm64', files: [`${prefix}-mac-arm64.dmg`, `${prefix}-mac-arm64.zip`] },
  { name: 'desktop-macOS-x64', files: [`${prefix}-mac-x64.dmg`, `${prefix}-mac-x64.zip`] },
  { name: 'desktop-Windows-x64', files: [`${prefix}-win-x64.exe`] },
  { name: 'desktop-Linux-x64', files: [`${prefix}-linux-x86_64.AppImage`, `${prefix}-linux-amd64.deb`] },
];
const verified = [];

// 四个平台都完整、版本一致且校验通过后，才准备可发布的附件。
for (const group of groups) {
  const directory = join(input, group.name);
  const manifest = await readFile(join(directory, 'SHA256SUMS.txt'), 'utf8');
  const entries = new Map();
  for (const line of manifest.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([^/\\]+)$/.exec(line);
    if (!match || !group.files.includes(match[2]) || entries.has(match[2])) {
      throw new Error(`${group.name} 的校验清单包含错误版本、重复或无效文件。`);
    }
    entries.set(match[2], match[1]);
  }
  for (const name of group.files) {
    if (!entries.has(name)) throw new Error(`缺少安装包的校验值：${name}`);
    const source = join(directory, name);
    const checksum = createHash('sha256').update(await readFile(source)).digest('hex');
    if (checksum !== entries.get(name)) throw new Error(`安装包校验失败：${name}`);
    verified.push({ name, source, checksum });
  }
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
verified.sort((a, b) => a.name.localeCompare(b.name));
for (const file of verified) await copyFile(file.source, join(output, file.name));
await writeFile(join(output, 'SHA256SUMS.txt'), verified.map((file) => `${file.checksum}  ${file.name}\n`).join(''));
console.log(`已核对 ${verified.length} 个 v${version} 安装包：${output}`);
