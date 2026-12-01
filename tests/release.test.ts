import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

/** 按对用户承诺的七种安装包构造四平台构建产物。 */
function artifacts() {
  const root = mkdtempSync(join(tmpdir(), 'mini-classroom-release-'));
  directories.push(root);
  const input = join(root, 'artifacts');
  const output = join(root, 'release');
  const platforms = [
    ['macOS-arm64', 'mac-arm64.dmg', 'mac-arm64.zip'],
    ['macOS-x64', 'mac-x64.dmg', 'mac-x64.zip'],
    ['Windows-x64', 'win-x64.exe'],
    ['Linux-x64', 'linux-x86_64.AppImage', 'linux-amd64.deb'],
  ];
  for (const [platform, ...suffixes] of platforms) {
    const folder = join(input, `desktop-${platform}`);
    mkdirSync(folder, { recursive: true });
    const manifest = [];
    for (const suffix of suffixes) {
      const name = `mini-classroom-${version}-${suffix}`;
      const content = `安装包内容：${name}`;
      writeFileSync(join(folder, name), content);
      manifest.push(`${createHash('sha256').update(content).digest('hex')}  ${name}`);
    }
    writeFileSync(join(folder, 'SHA256SUMS.txt'), manifest.join('\n') + '\n');
  }
  const run = () => execFileSync(process.execPath, [resolve('scripts/prepare-release.mjs'), input, output], { stdio: 'pipe' });
  return { input, output, run };
}

describe('自动发布安装包核验', () => {
  it('四平台通过后输出七个当前版本安装包和一份合并校验清单', () => {
    const { output, run } = artifacts();
    run();
    expect(readdirSync(output)).toHaveLength(8);
    const manifest = readFileSync(join(output, 'SHA256SUMS.txt'), 'utf8').trim().split('\n');
    expect(manifest).toHaveLength(7);
    for (const line of manifest) {
      const [checksum, name] = line.split('  ');
      expect(createHash('sha256').update(readFileSync(join(output, name!))).digest('hex')).toBe(checksum);
    }
  });

  it.each(['缺少平台', '文件损坏', '错误版本', '夹带文件'] as const)('%s 时停止发布，不替换已有附件', (condition) => {
    const { input, output, run } = artifacts();
    mkdirSync(output);
    writeFileSync(join(output, 'previous.txt'), '保留原附件');
    const folder = join(input, 'desktop-Windows-x64');
    const manifestPath = join(folder, 'SHA256SUMS.txt');
    const manifest = readFileSync(manifestPath, 'utf8');
    if (condition === '缺少平台') rmSync(folder, { recursive: true });
    if (condition === '文件损坏') writeFileSync(join(folder, `mini-classroom-${version}-win-x64.exe`), '损坏内容');
    if (condition === '错误版本') writeFileSync(manifestPath, manifest.replace(`-${version}-`, '-0.0.0-'));
    if (condition === '夹带文件') writeFileSync(manifestPath, manifest + `${'0'.repeat(64)}  .env\n`);
    expect(run).toThrow();
    expect(readdirSync(output)).toEqual(['previous.txt']);
    expect(readFileSync(join(output, 'previous.txt'), 'utf8')).toBe('保留原附件');
  });
});
