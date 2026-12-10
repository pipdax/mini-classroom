import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpdateChecker, findAvailableUpdate, type AvailableUpdate } from '../../src/desktop/updates';

const target = { currentVersion: '1.3.0', platform: 'darwin' as const, arch: 'arm64' };
const day = 24 * 60 * 60 * 1000;
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mini-classroom-updates-'));
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-02T00:00:00Z'));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

/** 构造已上传的真实命名安装包，不依赖本机平台或线上发布状态。 */
function release(version = '1.4.0', suffix = 'mac-arm64.dmg') {
  return {
    tag_name: `v${version}`, draft: false, prerelease: false,
    assets: [{ name: `mini-classroom-${version}-${suffix}`, state: 'uploaded', size: 1024 }],
  };
}

/** 模拟用户确认一键更新或打开失败后的下载入口。 */
async function confirmUpdate(_options: MessageBoxOptions): Promise<number> {
  return 0;
}

function client(overrides: Partial<Parameters<typeof createUpdateChecker>[0]> = {}) {
  const progressView = { update: vi.fn(), show: vi.fn(), close: vi.fn() };
  const options = {
    ...target,
    statePath: join(directory, 'update-state.json'),
    request: vi.fn(async () => Response.json([release()])),
    isAvailable: vi.fn(() => true),
    showMessage: vi.fn(async () => 1),
    openExternal: vi.fn(async () => {}),
    downloadInstaller: vi.fn(async () => join(directory, 'update.dmg')),
    openInstaller: vi.fn(async () => {}),
    onDownloadProgress: vi.fn(),
    showDownloadProgress: vi.fn(async () => progressView),
    reportError: vi.fn(),
    ...overrides,
  };
  return { ...options, progressView, checker: createUpdateChecker(options) };
}

describe('选择可安装的新版本', () => {
  it('按版本大小选择而不是按列表位置或字符串顺序，包含预发布测试版', async () => {
    const testRelease = { ...release('1.10.0'), prerelease: true };
    const request = vi.fn(async () => Response.json([release('1.9.0'), testRelease, release('1.8.0')]));
    await expect(findAvailableUpdate(target, request)).resolves.toEqual({
      version: '1.10.0', prerelease: true,
      url: 'https://github.com/pipdax/mini-classroom/releases/tag/v1.10.0',
      releaseNotes: '',
      installer: {
        name: 'mini-classroom-1.10.0-mac-arm64.dmg', size: 1024, sha256: undefined,
        url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.10.0/mini-classroom-1.10.0-mac-arm64.dmg',
      },
      checksums: undefined,
    });
    expect(request.mock.calls[0]).toEqual([
      'https://api.github.com/repos/pipdax/mini-classroom/releases?per_page=100&page=1',
      expect.objectContaining({ credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) }),
    ]);
  });

  it.each([
    ['1.4.0-beta.9', '1.4.0-beta.10', true],
    ['1.4.0-rc.1', '1.4.0', false],
    ['1.4.0', '1.4.1-beta.1', true],
  ])('%s 可以发现 %s，并正确标明测试版', async (currentVersion, nextVersion, isPrerelease) => {
    const request = vi.fn(async () => Response.json([release(nextVersion)]));
    await expect(findAvailableUpdate({ ...target, currentVersion }, request)).resolves.toMatchObject({ version: nextVersion, prerelease: isPrerelease });
  });

  it.each(['1.3.0', '1.2.9', '1.3.0-beta.1', '1.3.0+rebuild', 'nightly', '1.04.0'])('%s 不会被误报成更新', async (version) => {
    await expect(findAvailableUpdate(target, async () => Response.json([release(version)]))).resolves.toBeUndefined();
  });

  it.each([
    ['darwin', 'arm64', 'mac-arm64.dmg'],
    ['darwin', 'arm64', 'mac-arm64.zip'],
    ['darwin', 'x64', 'mac-x64.dmg'],
    ['win32', 'x64', 'win-x64.exe'],
    ['linux', 'x64', 'linux-x86_64.AppImage'],
    ['linux', 'x64', 'linux-amd64.deb'],
  ] as const)('%s %s 可识别 %s 安装包', async (platform, arch, suffix) => {
    await expect(findAvailableUpdate({ ...target, platform, arch }, async () => Response.json([release('1.4.0', suffix)]))).resolves.toMatchObject({ version: '1.4.0' });
  });

  it('草稿、缺包、错误架构、源码、空文件和未上传完成的附件都不提示', async () => {
    const releases = [
      { ...release('2.0.0'), draft: true },
      { ...release('1.9.0'), assets: [] },
      release('1.8.0', 'mac-x64.dmg'),
      release('1.7.0', 'win-x64.exe'),
      { ...release('1.6.0'), assets: [{ name: 'mini-classroom-1.6.0.zip', state: 'uploaded', size: 100 }] },
      { ...release('1.5.0'), assets: [{ name: 'mini-classroom-1.5.0-mac-arm64.dmg', state: 'uploaded', size: 0 }] },
      { ...release(), assets: [{ name: 'mini-classroom-1.4.0-mac-arm64.dmg', state: 'starter', size: 100 }] },
    ];
    await expect(findAvailableUpdate(target, async () => Response.json(releases))).resolves.toBeUndefined();
  });

  it('没有支持的架构时不推荐不兼容的安装包', async () => {
    await expect(findAvailableUpdate({ ...target, platform: 'linux', arch: 'arm64' }, async () => Response.json([release('1.4.0', 'linux-amd64.deb')]))).resolves.toBeUndefined();
  });

  it('按安装格式选择下载文件，附件 URL 只能来自本仓库的同一版本', async () => {
    const request = async () => Response.json([{
      ...release(), assets: [
        { name: 'mini-classroom-1.4.0-mac-arm64.zip', size: 10, state: 'uploaded' },
        { name: 'mini-classroom-1.4.0-mac-arm64.dmg', size: 20, state: 'uploaded', digest: `sha256:${'a'.repeat(64)}`, browser_download_url: 'https://untrusted.example/program' },
        { name: 'SHA256SUMS.txt', size: 100, state: 'uploaded' },
      ],
    }]);
    await expect(findAvailableUpdate(target, request)).resolves.toMatchObject({
      installer: { name: 'mini-classroom-1.4.0-mac-arm64.dmg', size: 20, sha256: 'a'.repeat(64), url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.4.0/mini-classroom-1.4.0-mac-arm64.dmg' },
      checksums: { name: 'SHA256SUMS.txt', url: 'https://github.com/pipdax/mini-classroom/releases/download/v1.4.0/SHA256SUMS.txt' },
    });
  });

  it.each(['deb', 'AppImage'] as const)('Linux %s 安装版保持原来的安装格式', async (linuxPackage) => {
    const request = async () => Response.json([{ ...release(), assets: [
      { name: 'mini-classroom-1.4.0-linux-x86_64.AppImage', size: 10, state: 'uploaded' },
      { name: 'mini-classroom-1.4.0-linux-amd64.deb', size: 20, state: 'uploaded' },
    ] }]);
    await expect(findAvailableUpdate({ ...target, platform: 'linux', arch: 'x64', linuxPackage }, request)).resolves.toMatchObject({
      installer: { name: expect.stringMatching(new RegExp(`\\.${linuxPackage}$`)) },
    });
  });

  it('较新版本尚无本机安装包时，仍可推荐可用的较低新版本', async () => {
    await expect(findAvailableUpdate(target, async () => Response.json([
      release('1.5.0', 'mac-x64.dmg'), release('1.4.0'),
    ]))).resolves.toMatchObject({ version: '1.4.0' });
  });

  it('更新说明必须属于本次推荐的可安装版本，不能混入较新但不兼容版本的说明', async () => {
    await expect(findAvailableUpdate(target, async () => Response.json([
      { ...release('1.5.0', 'mac-x64.dmg'), body: '仅供 Intel 版本的改动。' },
      { ...release('1.4.0'), body: '## 本次更新\n- 修复学习提醒。\n- 改善更新检查。' },
      { ...release('1.3.0'), body: '旧版本的说明。' },
    ]))).resolves.toMatchObject({ version: '1.4.0', releaseNotes: '## 本次更新\n- 修复学习提醒。\n- 改善更新检查。' });
  });

  it('跨页寻找最高版本，分页与下载入口都限定在项目仓库', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json([{ ...release(), body: '第一页的旧说明。' }], { headers: { Link: '<https://untrusted.example/releases>; rel="next"' } }))
      .mockResolvedValueOnce(Response.json([{ ...release('1.5.0'), body: '第二页的新版本说明。', html_url: 'file:///untrusted' }]));
    await expect(findAvailableUpdate(target, request)).resolves.toMatchObject({
      version: '1.5.0', url: 'https://github.com/pipdax/mini-classroom/releases/tag/v1.5.0',
      releaseNotes: '第二页的新版本说明。',
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'https://api.github.com/repos/pipdax/mini-classroom/releases?per_page=100&page=1',
      'https://api.github.com/repos/pipdax/mini-classroom/releases?per_page=100&page=2',
    ]);
    expect(request.mock.calls[1]![1].signal).toBe(request.mock.calls[0]![1].signal);
  });

  it.each([403, 429, 500])('HTTP %s 应报告检查失败，不冒充没有更新', async (status) => {
    await expect(findAvailableUpdate(target, async () => new Response('', { status }))).rejects.toThrow(`HTTP ${status}`);
  });

  it('响应结构异常或当前版本不合法时检查失败', async () => {
    await expect(findAvailableUpdate(target, async () => Response.json({ message: 'invalid' }))).rejects.toThrow();
    const request = vi.fn();
    await expect(findAvailableUpdate({ ...target, currentVersion: 'unknown' }, request)).rejects.toThrow('当前应用版本');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('桌面更新提醒与用户选择', () => {
  it.each([false, true])('手动检查=%s 时直接显示对应版本的说明，不额外请求或自动打开网页', async (manual) => {
    const body = '## 改进\n- 更新提示现在可以查看发布说明。\n- 保留已有学习记录。';
    const request = vi.fn(async () => Response.json([{ ...release(), body }]));
    const app = client({ request });
    await app.checker.check(manual);
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: '发现微课堂 1.4.0',
      detail: expect.stringContaining(body),
      buttons: ['一键更新', '稍后提醒', '跳过此版本', '查看完整说明'],
    }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(app.openExternal).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', ' \r\n\t '])('说明为 %j 时明确提示缺少说明，仍然提供正常的更新选择', async (body) => {
    const app = client({ request: async () => Response.json([{ ...release(), body }]) });
    await app.checker.check();
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: '发现微课堂 1.4.0',
      detail: expect.stringContaining('此版本暂未提供更新说明。'),
      buttons: ['一键更新', '稍后提醒', '跳过此版本', '查看完整说明'],
    }));
    expect(app.reportError).not.toHaveBeenCalled();
  });

  it.each([
    ['单段长说明', '修复更新提醒。'.repeat(1000) + '结尾的重要说明'],
    ['大量短行', Array.from({ length: 100 }, (_, index) => `- 改进 ${index + 1}`).join('\n') + '\n结尾的重要说明'],
    ['表情符号', '🚀'.repeat(1000) + '结尾的重要说明'],
  ])('%s 显示有界预览并指引查看全文，下载仍指向同一版本', async (_kind, body) => {
    const showMessage = vi.fn(async () => 3);
    const app = client({ request: async () => Response.json([{ ...release(), body }]), showMessage });
    await app.checker.check();
    const detail = vi.mocked(app.showMessage).mock.calls[0]![0].detail!;
    expect(detail).toContain('仅显示部分内容');
    expect(detail).toContain('完整说明');
    expect(detail).not.toContain('结尾的重要说明');
    expect(detail.length).toBeLessThan(1600);
    expect(detail.split('\n').length).toBeLessThan(25);
    expect(detail).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(app.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/pipdax/mini-classroom/releases/tag/v1.4.0');
  });

  it('保留短说明的全文和段落，只统一换行及首尾空白', async () => {
    const app = client({ request: async () => Response.json([{ ...release(), body: ' \r\n改进提醒\r\n\r\n保留学习记录\r\n ' }]) });
    await app.checker.check();
    const detail = vi.mocked(app.showMessage).mock.calls[0]![0].detail!;
    expect(detail).toContain('改进提醒\n\n保留学习记录');
    expect(detail).not.toContain('仅显示部分内容');
    expect(detail).not.toContain('\r');
  });

  it('自动检查提示新版本，稍后提醒不会打开浏览器', async () => {
    const app = client();
    await app.checker.check();
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: '发现微课堂 1.4.0', buttons: ['一键更新', '稍后提醒', '跳过此版本', '查看完整说明'], cancelId: 1,
    }));
    expect(app.openExternal).not.toHaveBeenCalled();
  });

  it('一键更新先下载安装包再打开，成功时不跳转浏览器', async () => {
    const app = client({ showMessage: confirmUpdate });
    await app.checker.check();
    expect(app.downloadInstaller).toHaveBeenCalledTimes(1);
    expect(app.openInstaller).toHaveBeenCalledExactlyOnceWith(join(directory, 'update.dmg'));
    expect(app.openExternal).not.toHaveBeenCalled();
    expect(app.onDownloadProgress).toHaveBeenLastCalledWith(-1);
    expect(app.progressView.close).toHaveBeenCalledTimes(1);
  });

  it('下载进度持续传给可视进度条，完成后关闭窗口', async () => {
    const app = client({ showMessage: confirmUpdate, downloadInstaller: async (_update, _signal, onProgress) => {
      onProgress(0.25);
      onProgress(0.7);
      onProgress(1);
      return join(directory, 'update.dmg');
    } });
    await app.checker.check();
    expect(app.progressView.update.mock.calls).toEqual([[0.25], [0.7], [1]]);
    expect(app.progressView.close).toHaveBeenCalledTimes(1);
    expect(app.openInstaller).toHaveBeenCalledTimes(1);
  });

  it.each(['下载失败', '校验失败', '打开失败'])('%s 提供 GitHub 手动下载入口，并跳转到同一个版本', async (failure) => {
    const app = client({
      showMessage: confirmUpdate,
      downloadInstaller: vi.fn(async () => { if (failure !== '打开失败') throw new Error(failure); return join(directory, 'update.dmg'); }),
      openInstaller: vi.fn(async () => { throw new Error('打开失败'); }),
    });
    await app.checker.check();
    expect(app.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/pipdax/mini-classroom/releases/tag/v1.4.0');
    if (failure !== '打开失败') expect(app.openInstaller).not.toHaveBeenCalled();
    expect(app.onDownloadProgress).toHaveBeenLastCalledWith(-1);
  });

  it('下载失败后选择稍后再试不会自动打开 GitHub', async () => {
    const showMessage = vi.fn(async (options: MessageBoxOptions) => options.title === '未能完成更新' ? 1 : confirmUpdate(options));
    const app = client({ showMessage, downloadInstaller: async () => { throw new Error('断网'); } });
    await app.checker.check();
    expect(showMessage).toHaveBeenLastCalledWith(expect.objectContaining({ buttons: ['前往 GitHub 手动下载', '稍后再试'] }));
    expect(app.openExternal).not.toHaveBeenCalled();
    expect(app.openInstaller).not.toHaveBeenCalled();
  });

  it('用户取消下载时终止请求，不打开安装包也不显示失败提示', async () => {
    const showMessage = vi.fn(async () => 0);
    const app = client({ showMessage, showDownloadProgress: async (_update, onCancel) => {
      onCancel();
      return { show: vi.fn(), update: vi.fn(), close: vi.fn() };
    }, downloadInstaller: async (_update, signal) => {
      await Promise.resolve();
      signal.throwIfAborted();
      throw new Error('下载本应被取消');
    } });
    await app.checker.check();
    expect(app.openInstaller).not.toHaveBeenCalled();
    expect(app.openExternal).not.toHaveBeenCalled();
    expect(showMessage).not.toHaveBeenCalledWith(expect.objectContaining({ title: '未能完成更新' }));
    expect(app.reportError).not.toHaveBeenCalled();
  });

  it('下载中重复检查不重复下载，退出可中止当前下载', async () => {
    const downloadInstaller = vi.fn(async (_update: AvailableUpdate, signal: AbortSignal): Promise<string> => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const app = client({ showMessage: confirmUpdate, downloadInstaller });
    const first = app.checker.check();
    await vi.waitFor(() => expect(downloadInstaller).toHaveBeenCalledTimes(1));
    const repeated = app.checker.check(true);
    expect(app.progressView.show).toHaveBeenCalledTimes(1);
    app.checker.cancelDownload();
    await Promise.all([first, repeated]);
    expect(downloadInstaller).toHaveBeenCalledTimes(1);
    expect(app.openInstaller).not.toHaveBeenCalled();
    expect(app.openExternal).not.toHaveBeenCalled();
    expect(app.onDownloadProgress).toHaveBeenLastCalledWith(-1);
  });

  it('进度窗口加载失败时保留手动下载入口，不启动看不见的下载', async () => {
    const app = client({ showMessage: confirmUpdate, showDownloadProgress: async () => { throw new Error('下载窗口未能打开'); } });
    await app.checker.check();
    expect(app.downloadInstaller).not.toHaveBeenCalled();
    expect(app.openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/pipdax/mini-classroom/releases/tag/v1.4.0');
  });

  it('稍后提醒至少等待 24 小时，重启仍遵守间隔，到期可以再次提示', async () => {
    const app = client();
    await app.checker.check();
    await app.checker.check();
    expect(app.request).toHaveBeenCalledTimes(1);
    const reopened = client();
    vi.mocked(Date.now).mockReturnValue(Date.now() + day - 1);
    await reopened.checker.check();
    expect(reopened.request).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockReturnValue(Date.now() + 1);
    await reopened.checker.check();
    expect(reopened.request).toHaveBeenCalledTimes(1);
    expect(reopened.showMessage).toHaveBeenCalledTimes(1);
  });

  it('跳过选择跨重启保存，只跳过所选版本，后续新版本仍提醒', async () => {
    await client({ showMessage: async () => 2 }).checker.check();
    vi.mocked(Date.now).mockReturnValue(Date.now() + day);
    const reopened = client();
    await reopened.checker.check();
    expect(reopened.showMessage).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockReturnValue(Date.now() + day);
    const newer = client({ request: async () => Response.json([release('1.5.0')]) });
    await newer.checker.check();
    expect(newer.showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '发现微课堂 1.5.0' }));
  });

  it('手动检查可随时找回跳过的版本，不受自动检查间隔限制', async () => {
    await client({ showMessage: async () => 2 }).checker.check();
    const reopened = client();
    await reopened.checker.check(true);
    expect(reopened.request).toHaveBeenCalledTimes(1);
    expect(reopened.showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '发现微课堂 1.4.0' }));
  });

  it('对跳过的版本改选稍后提醒后，恢复后续自动提醒', async () => {
    await client({ showMessage: async () => 2 }).checker.check();
    await client().checker.check(true);
    vi.mocked(Date.now).mockReturnValue(Date.now() + day);
    const reopened = client();
    await reopened.checker.check();
    expect(reopened.showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '发现微课堂 1.4.0' }));
  });

  it('自动检查没有新版时静默，手动检查明确告知结果', async () => {
    const app = client({ request: async () => Response.json([]) });
    await app.checker.check();
    expect(app.showMessage).not.toHaveBeenCalled();
    await app.checker.check(true);
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '暂无适合这台电脑的新版本' }));
  });

  it.each(['断网', '超时', '限流'])('%s 不影响自动启动，手动检查有失败反馈且可再次重试', async (failure) => {
    const request = vi.fn(async (): Promise<Response> => { throw new Error(failure); });
    const app = client({ request });
    await expect(app.checker.check()).resolves.toBeUndefined();
    expect(app.showMessage).not.toHaveBeenCalled();
    await client({ request }).checker.check();
    expect(request).toHaveBeenCalledTimes(1);
    await app.checker.check(true);
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({ message: '暂时无法检查更新' }));
    request.mockResolvedValue(Response.json([release()]));
    await app.checker.check(true);
    expect(app.showMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: '发现微课堂 1.4.0' }));
  });

  it('自动检查进行中点击手动检查只请求一次，并收到没有新版的明确反馈', async () => {
    let resolveRequest!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    const app = client({ request });
    const automatic = app.checker.check();
    const manual = app.checker.check(true);
    resolveRequest(Response.json([]));
    await Promise.all([automatic, manual]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(app.showMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: '暂无适合这台电脑的新版本' }));
  });

  it('请求期间退出或开始导入记录后不弹窗，恢复可用前也不发新请求', async () => {
    let resolveRequest!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    const isAvailable = vi.fn(() => true);
    const app = client({ request, isAvailable });
    const checking = app.checker.check();
    isAvailable.mockReturnValue(false);
    resolveRequest(Response.json([release()]));
    await checking;
    await app.checker.check(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(app.showMessage).not.toHaveBeenCalled();
  });

  it('本地检查状态损坏时仍能检查，系统时间回拨也不会永久停止检查', async () => {
    writeFileSync(join(directory, 'update-state.json'), '{broken');
    const app = client();
    await app.checker.check();
    expect(app.reportError).toHaveBeenCalledTimes(1);
    expect(app.showMessage).toHaveBeenCalledTimes(1);
    vi.mocked(Date.now).mockReturnValue(Date.now() - day);
    await app.checker.check();
    expect(app.showMessage).toHaveBeenCalledTimes(2);
  });

  it('无法保存检查状态时仍能提示更新，也不在同次运行里重复自动检查', async () => {
    const app = client({ statePath: join(directory, 'unwritable', 'state.json') });
    writeFileSync(join(directory, 'unwritable'), '这里是文件，不是目录');
    await app.checker.check();
    await app.checker.check();
    expect(app.request).toHaveBeenCalledTimes(1);
    expect(app.showMessage).toHaveBeenCalledTimes(1);
    expect(app.reportError).toHaveBeenCalled();
  });

  it('打开浏览器失败时提示下载页未打开，不谎报检查失败', async () => {
    const showMessage = vi.fn(async () => 3);
    const app = client({ showMessage, openExternal: async () => { throw new Error('系统浏览器不可用'); } });
    await app.checker.check();
    expect(showMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: '没有打开下载页，请稍后重试。' }));
  });
});
