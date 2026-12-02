import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpdateChecker, findAvailableUpdate } from '../../src/desktop/updates';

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

function client(overrides: Partial<Parameters<typeof createUpdateChecker>[0]> = {}) {
  const options = {
    ...target,
    statePath: join(directory, 'update-state.json'),
    request: vi.fn(async () => Response.json([release()])),
    isAvailable: vi.fn(() => true),
    showMessage: vi.fn(async () => 1),
    openExternal: vi.fn(async () => {}),
    reportError: vi.fn(),
    ...overrides,
  };
  return { ...options, checker: createUpdateChecker(options) };
}

describe('选择可安装的新版本', () => {
  it('按版本大小选择而不是按列表位置或字符串顺序，包含预发布测试版', async () => {
    const testRelease = { ...release('1.10.0'), prerelease: true };
    const request = vi.fn(async () => Response.json([release('1.9.0'), testRelease, release('1.8.0')]));
    await expect(findAvailableUpdate(target, request)).resolves.toEqual({
      version: '1.10.0', prerelease: true,
      url: 'https://github.com/pipdax/mini-classroom/releases/tag/v1.10.0',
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

  it('较新版本尚无本机安装包时，仍可推荐可用的较低新版本', async () => {
    await expect(findAvailableUpdate(target, async () => Response.json([
      release('1.5.0', 'mac-x64.dmg'), release('1.4.0'),
    ]))).resolves.toMatchObject({ version: '1.4.0' });
  });

  it('跨页寻找最高版本，分页与下载入口都限定在项目仓库', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json([release()], { headers: { Link: '<https://untrusted.example/releases>; rel="next"' } }))
      .mockResolvedValueOnce(Response.json([{ ...release('1.5.0'), html_url: 'file:///untrusted' }]));
    await expect(findAvailableUpdate(target, request)).resolves.toMatchObject({
      version: '1.5.0', url: 'https://github.com/pipdax/mini-classroom/releases/tag/v1.5.0',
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
  it('自动检查提示新版本，稍后提醒不会打开浏览器', async () => {
    const app = client();
    await app.checker.check();
    expect(app.showMessage).toHaveBeenCalledWith(expect.objectContaining({
      message: '发现微课堂 1.4.0', buttons: ['前往下载', '稍后提醒', '跳过此版本'], cancelId: 1,
    }));
    expect(app.openExternal).not.toHaveBeenCalled();
  });

  it('选择下载只打开对应版本发布页', async () => {
    const openExternal = vi.fn(async () => {});
    const app = client({ showMessage: async () => 0, openExternal });
    await app.checker.check();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://github.com/pipdax/mini-classroom/releases/tag/v1.4.0');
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
    const showMessage = vi.fn(async () => 0);
    const app = client({ showMessage, openExternal: async () => { throw new Error('系统浏览器不可用'); } });
    await app.checker.check();
    expect(showMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: '没有打开下载页，请稍后重试。' }));
  });
});
