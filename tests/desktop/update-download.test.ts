import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadUpdate, type UpdateAsset } from '../../src/desktop/update-download';

const content = Buffer.from('用于验证下载完整性的小文件，并非可执行程序。');
const digest = createHash('sha256').update(content).digest('hex');
const installer: UpdateAsset = {
  name: 'mini-classroom-1.5.0-mac-arm64.dmg', size: content.length, sha256: digest,
  url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.5.0/mini-classroom-1.5.0-mac-arm64.dmg',
};
let directory: string;

beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'mini-classroom-download-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

function options(overrides: Partial<Parameters<typeof downloadUpdate>[0]> = {}) {
  return {
    installer, directory, signal: new AbortController().signal,
    request: vi.fn(async () => new Response(content)), onProgress: vi.fn(), ...overrides,
  };
}

describe('安装包下载与完整性校验', () => {
  it('分块下载后验证内容与摘要，只留下完整的安装包并报告进度', async () => {
    const request = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(content.subarray(0, 8));
      controller.enqueue(content.subarray(8));
      controller.close();
    } })));
    const download = options({ request });
    const path = await downloadUpdate(download);
    expect(readFileSync(path)).toEqual(content);
    expect(readdirSync(directory)).toEqual([installer.name]);
    expect(download.onProgress).toHaveBeenCalledWith(8 / content.length);
    expect(download.onProgress).toHaveBeenLastCalledWith(1);
    expect(request).toHaveBeenCalledExactlyOnceWith(installer.url, expect.objectContaining({ redirect: 'follow', credentials: 'omit', signal: expect.any(AbortSignal) }));
  });

  it('GitHub 没有摘要的旧附件使用同一版本的 SHA256SUMS 清单', async () => {
    const manifest = `${'0'.repeat(64)}  other.dmg\n${digest}  ${installer.name}\n`;
    const checksums = { name: 'SHA256SUMS.txt', size: Buffer.byteLength(manifest), url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.5.0/SHA256SUMS.txt' };
    const request = vi.fn(async (url: string) => url === checksums.url ? new Response(manifest) : new Response(content));
    const path = await downloadUpdate(options({ installer: { ...installer, sha256: undefined }, checksums, request }));
    expect(readFileSync(path)).toEqual(content);
    expect(request.mock.calls.map(([url]) => url)).toEqual([checksums.url, installer.url]);
  });

  it.each(['摘要错误', '下载不完整', '超出声明大小', '网络中断', 'HTTP 错误'])('%s 时拒绝安装包并清理临时文件，保留已有文件', async (failure) => {
    const destination = join(directory, installer.name);
    writeFileSync(destination, '之前的完整文件');
    const request = async () => {
      if (failure === 'HTTP 错误') return new Response('', { status: 503 });
      if (failure === '网络中断') return new Response(new ReadableStream({ start(controller) { controller.error(new Error('连接断开')); } }));
      if (failure === '下载不完整') return new Response(content.subarray(0, 3));
      if (failure === '超出声明大小') return new Response(Buffer.concat([content, Buffer.from('额外内容')]));
      return new Response(content);
    };
    await expect(downloadUpdate(options({ request, installer: { ...installer, sha256: failure === '摘要错误' ? '0'.repeat(64) : digest } }))).rejects.toThrow();
    expect(readdirSync(directory)).toEqual([installer.name]);
    expect(readFileSync(destination, 'utf8')).toBe('之前的完整文件');
  });

  it.each(['无清单', '缺少本文件', '重复条目', '过大清单', '清单不完整'])('%s 时不能跳过校验直接下载和打开安装包', async (failure) => {
    let manifest = `${digest}  ${installer.name}\n`;
    if (failure === '缺少本文件') manifest = `${digest}  other.dmg\n`;
    if (failure === '重复条目') manifest += manifest;
    const checksums = failure === '无清单' ? undefined : {
      name: 'SHA256SUMS.txt', url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.5.0/SHA256SUMS.txt',
      size: failure === '过大清单' ? 100_000 : Buffer.byteLength(manifest) + (failure === '清单不完整' ? 10 : 0),
    };
    const request = vi.fn(async () => new Response(manifest));
    await expect(downloadUpdate(options({ installer: { ...installer, sha256: undefined }, checksums, request }))).rejects.toThrow();
    expect(request).not.toHaveBeenCalledWith(installer.url, expect.anything());
    expect(readdirSync(directory)).toEqual([]);
  });

  it('用户取消会停止流式下载并清除未完成文件', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const request = async () => new Response(new ReadableStream({ start(stream) { stream.enqueue(content.subarray(0, 3)); }, cancel }));
    await expect(downloadUpdate(options({ request, signal: controller.signal, onProgress: () => controller.abort() }))).rejects.toThrow();
    expect(cancel).toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
  });

  it('取消发生在开始前时不发请求也不产生文件', async () => {
    const controller = new AbortController();
    controller.abort();
    const download = options({ signal: controller.signal });
    await expect(downloadUpdate(download)).rejects.toThrow();
    expect(download.request).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
  });

  it.each(['../escape.dmg', '..\\escape.dmg', '/tmp/escape.dmg', '..'])('拒绝通过 %s 写入下载目录之外', async (name) => {
    const download = options({ installer: { ...installer, name } });
    await expect(downloadUpdate(download)).rejects.toThrow('文件名无效');
    expect(download.request).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual([]);
  });

  it('保存失败不会留下可被误当成安装包的文件', async () => {
    const occupied = join(directory, 'not-a-directory');
    writeFileSync(occupied, '保留原文件');
    await expect(downloadUpdate(options({ directory: occupied }))).rejects.toThrow();
    expect(readFileSync(occupied, 'utf8')).toBe('保留原文件');
    expect(existsSync(join(directory, installer.name))).toBe(false);
  });

  it('AppImage 校验完成后具有运行权限', async () => {
    const path = await downloadUpdate(options({ installer: { ...installer, name: 'mini-classroom-1.5.0-linux-x86_64.AppImage' } }));
    expect(readFileSync(path)).toEqual(content);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o100).toBe(0o100);
  });
});
